// Ported from rera/flagstage infrastructure/026-custom-domains/template.yaml @ 27a19bd0c040d40ce2356d6758bb7127657ab782
// Hostname keys have no slash. Redirect keys are the hostname plus the path.
// A query string is part of the key, sorted and encoded, so /?p=ID matches.
// Plugin edge rules are keys that start with "@" and carry the hostname:
// "@e:host" lists the kinds present, "@r:host/path" is a redirect "status target"
// ("301q" keeps the query string), "@p:host/dir/" one for "/dir/*" with $1 the
// rest of the path, "@w:host/path" a rewrite, "@q:host/path" JSON query-string
// rewrites, and "@o:host" JSON origin routes. An origin route passes the request
// to another origin and wins over every other rule. It matches the URI as sent,
// not decoded, as the stack's CloudFront path patterns do.
// ROUTE_ORIGINS is true only in the copy on the stack's uncached origin route
// behaviors. A cached behavior keys on the URI alone, and a routed request keeps
// its URI, so routing there could fill another site's cache entry.
import cf from "cloudfront";
var kvsHandle = cf.kvs();
var ROUTE_ORIGINS = false;

function notFound() {
  return {
    statusCode: 404,
    statusDescription: "Not Found",
    headers: {
      "content-type": { value: "text/plain; charset=utf-8" }
    },
    body: "Not Found"
  };
}

function moved(target) {
  return {
    statusCode: 301,
    statusDescription: "Moved Permanently",
    headers: {
      location: { value: target }
    }
  };
}

function queryPairs(qs) {
  var pairs = [];
  if (!qs) return pairs;
  var names = Object.keys(qs);
  for (var i = 0; i < names.length; i++) {
    var name = names[i];
    var entry = qs[name];
    if (!entry) continue;
    if (entry.multiValue && entry.multiValue.length) {
      for (var j = 0; j < entry.multiValue.length; j++) {
        var item = entry.multiValue[j];
        pairs.push([name, item && item.value != null ? String(item.value) : ""]);
      }
    } else {
      pairs.push([name, entry.value != null ? String(entry.value) : ""]);
    }
  }
  return pairs;
}

function encodePairs(pairs) {
  var parts = [];
  for (var k = 0; k < pairs.length; k++) {
    parts.push(encodeURIComponent(pairs[k][0]) + "=" + encodeURIComponent(pairs[k][1]));
  }
  return parts.join("&");
}

function canonicalQuery(qs) {
  var pairs = queryPairs(qs);
  if (!pairs.length) return "";
  pairs.sort(function (left, right) {
    if (left[0] < right[0]) return -1;
    if (left[0] > right[0]) return 1;
    if (left[1] < right[1]) return -1;
    if (left[1] > right[1]) return 1;
    return 0;
  });
  return encodePairs(pairs);
}

async function redirectTarget(host, path, qs) {
  var query = canonicalQuery(qs);
  if (query) {
    try {
      var specific = await kvsHandle.get(host + path + "?" + query);
      if (specific) return specific;
    } catch (err) {
      // A missing key rejects. Fall through to the path, then to the file.
    }
  }
  try {
    var plain = await kvsHandle.get(host + path);
    return plain;
  } catch (err) {
    return "";
  }
}

async function kvGet(key) {
  try {
    var value = await kvsHandle.get(key);
    return value || "";
  } catch (err) {
    return "";
  }
}

function trimSlash(path) {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function parseList(raw) {
  try {
    var list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch (err) {
    return [];
  }
}

function matchesOrigin(pattern, path) {
  if (pattern.length > 2 && pattern.substring(pattern.length - 2) === "/*") {
    return path.indexOf(pattern.substring(0, pattern.length - 1)) === 0;
  }
  return path === pattern;
}

async function routeToOrigin(request, host, path) {
  var storedRoutes = await kvGet("@o:" + host);
  var routes = parseList(storedRoutes);
  for (var i = 0; i < routes.length; i++) {
    var route = routes[i];
    if (!route || typeof route.p !== "string" || typeof route.d !== "string") continue;
    if (!matchesOrigin(route.p, path)) continue;
    cf.updateRequestOrigin({
      domainName: route.d,
      originAccessControlConfig: { enabled: false },
      customOriginConfig: {
        port: route.n || 443,
        protocol: "https",
        sslProtocols: ["TLSv1.2"]
      }
    });
    return request;
  }
  return null;
}

function firstValue(pairs, name) {
  for (var i = 0; i < pairs.length; i++) {
    if (pairs[i][0] === name) return pairs[i][1];
  }
  return null;
}

function withParam(pairs, name, value) {
  var next = [];
  var placed = false;
  for (var i = 0; i < pairs.length; i++) {
    if (pairs[i][0] !== name) {
      next.push(pairs[i]);
    } else if (value !== null && !placed) {
      next.push([name, value]);
      placed = true;
    }
  }
  return next;
}

var STATUS_TEXT = {
  301: "Moved Permanently",
  302: "Found",
  307: "Temporary Redirect",
  308: "Permanent Redirect"
};

function redirectTo(status, target) {
  return {
    statusCode: status,
    statusDescription: STATUS_TEXT[status] || "Found",
    headers: {
      location: { value: target }
    }
  };
}

function storedRedirect(raw, capture, qs) {
  var space = raw.indexOf(" ");
  if (space < 1) return null;
  var head = raw.substring(0, space);
  var status = parseInt(head, 10);
  if (!STATUS_TEXT[status]) return null;
  var target = raw.substring(space + 1);
  if (capture !== null) {
    target = target.split("$1").join(capture);
  }
  target = target.replace(/[^\x21-\x7e]/g, function (char) {
    return encodeURIComponent(char);
  });
  if (target.charAt(0) === "/") target = target.replace(/^[\/\\]{2,}/, "/");
  if (head.indexOf("q") !== -1) {
    var query = encodePairs(queryPairs(qs));
    if (query) target += (target.indexOf("?") === -1 ? "?" : "&") + query;
  }
  return redirectTo(status, target);
}

// Look up each directory of the path, longest first, from the deepest stored
// prefix, whose slash count follows the letters in "@e:host".
async function prefixRedirect(host, rawPath, qs, deepest) {
  var parts = rawPath.split("/");
  for (var n = Math.min(parts.length - 1, deepest); n > 0; n--) {
    var prefix = parts.slice(0, n).join("/") + "/";
    var raw = await kvGet("@p:" + host + prefix);
    if (raw) {
      var response = storedRedirect(raw, rawPath.substring(prefix.length), qs);
      if (response) return response;
    }
  }
  return null;
}

// Returns a response for a redirect, a path to serve instead, or null.
async function applyEdge(flags, host, path, qs, rawPath) {
  var trimmed = trimSlash(path);
  var raw;
  if (flags.indexOf("r") !== -1) {
    var storedExact = await kvGet("@r:" + host + trimmed);
    var exact = storedRedirect(storedExact, null, qs);
    if (exact) return { response: exact };
  }
  if (flags.indexOf("p") !== -1) {
    var pattern = await prefixRedirect(host, rawPath, qs, parseInt(flags.replace(/\D/g, ""), 10));
    if (pattern) return { response: pattern };
  }
  if (flags.indexOf("w") !== -1) {
    raw = await kvGet("@w:" + host + trimmed);
    if (raw) return { uri: raw };
  }
  if (flags.indexOf("q") === -1) return null;
  var storedRules = await kvGet("@q:" + host + trimmed);
  var rules = parseList(storedRules);
  var pairs = queryPairs(qs);
  for (var i = 0; i < rules.length; i++) {
    var rule = rules[i];
    if (!rule || typeof rule.p !== "string" || typeof rule.t !== "string") continue;
    var given = firstValue(pairs, rule.p);
    if (given === null || !/^\d{1,9}$/.test(given)) continue;
    var value = parseInt(given, 10);
    var page;
    if (rule.m === "p") {
      page = value;
    } else {
      var size = rule.s;
      if (!(size >= 1) || Math.floor(size) !== size) continue;
      if (value % size !== 0) {
        var aligned = Math.floor(value / size) * size;
        var kept = withParam(pairs, rule.p, aligned === 0 ? null : String(aligned));
        var search = encodePairs(kept);
        return { response: redirectTo(301, search ? path + "?" + search : path) };
      }
      page = Math.floor(value / size) + 1;
    }
    if (page <= 1) continue;
    return { uri: rule.t.split("{n}").join(String(page)) };
  }
  return null;
}

async function handler(event) {
  var request = event.request;
  var hostHeader = request.headers.host;
  if (!hostHeader || !hostHeader.value) {
    return notFound();
  }
  var host = hostHeader.value.toLowerCase();
  var colon = host.indexOf(":");
  if (colon !== -1) {
    host = host.substring(0, colon);
  }
  var prefix;
  try {
    prefix = await kvsHandle.get(host);
  } catch (err) {
    return notFound();
  }
  if (!prefix) {
    return notFound();
  }
  if (prefix.charAt(prefix.length - 1) !== "/") {
    prefix = prefix + "/";
  }
  var uri = request.uri;
  try {
    uri = decodeURIComponent(uri);
  } catch (err) {
    return notFound();
  }
  if (uri.indexOf("\\") !== -1) {
    return notFound();
  }
  var parts = uri.split("/");
  for (var i = 0; i < parts.length; i++) {
    if (parts[i] === "." || parts[i] === "..") {
      return notFound();
    }
  }
  var path = uri || "/";
  if (path.charAt(0) !== "/") path = "/" + path;
  var flags = await kvGet("@e:" + host);
  if (ROUTE_ORIGINS && flags.indexOf("o") !== -1) {
    var routed = await routeToOrigin(request, host, request.uri);
    if (routed) return routed;
  }
  var target = await redirectTarget(host, path, request.querystring);
  if (target) return moved(target);
  if (flags) {
    var edge = await applyEdge(flags, host, path, request.querystring, request.uri);
    if (edge && edge.response) return edge.response;
    if (edge && edge.uri) {
      uri = edge.uri.charAt(0) === "/" ? edge.uri : "/" + edge.uri;
    }
  }
  if (uri === "/" || uri === "") {
    request.uri = "/" + prefix + "index.html";
    return request;
  }
  if (uri.charAt(0) === "/") {
    uri = uri.substring(1);
  }
  if (uri.charAt(uri.length - 1) === "/") {
    request.uri = "/" + prefix + uri + "index.html";
    return request;
  }
  var lastSlash = uri.lastIndexOf("/");
  var lastSeg = lastSlash === -1 ? uri : uri.substring(lastSlash + 1);
  if (lastSeg.indexOf(".") === -1) {
    request.uri = "/" + prefix + uri + "/index.html";
    return request;
  }
  request.uri = "/" + prefix + uri;
  return request;
}
