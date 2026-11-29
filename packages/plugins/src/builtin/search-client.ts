/**
 * The browser side of the Search plugin. One module serves both providers:
 * `config.provider` says where results come from. Results are built with
 * `textContent`, and a result address must be http, https, or a path.
 */
export const SEARCH_MODULE = `export default function (config) {
  var roots = document.querySelectorAll("[data-fs-search]");
  if (!roots.length) return;
  var index = null;

  function words(text) {
    return String(text || "").toLowerCase().split(/[^\\p{L}\\p{N}]+/u).filter(Boolean);
  }

  function loadIndex() {
    if (!index) {
      index = fetch(config.indexUrl)
        .then(function (response) {
          if (!response.ok) throw new Error("The search index did not load.");
          return response.json();
        })
        .then(function (data) {
          var pages = data && data.pages ? data.pages : [];
          pages.forEach(function (page) {
            page.l = {
              t: String(page.t || "").toLowerCase(),
              d: String(page.d || "").toLowerCase(),
              s: String(page.s || "").toLowerCase(),
              g: (page.g || []).join(" ").toLowerCase(),
              x: String(page.x || "").toLowerCase()
            };
          });
          return pages;
        })
        .catch(function (error) {
          index = null;
          throw error;
        });
    }
    return index;
  }

  function searchNative(query) {
    var terms = words(query);
    if (!terms.length) return Promise.resolve([]);
    return loadIndex().then(function (pages) {
      var found = [];
      pages.forEach(function (page) {
        var score = 0;
        for (var i = 0; i < terms.length; i += 1) {
          var term = terms[i];
          var hit = 0;
          var at = page.l.t.indexOf(term);
          if (at === 0) hit += 8;
          else if (at > -1) hit += 5;
          if (page.l.g.indexOf(term) > -1) hit += 3;
          if (page.l.s.indexOf(term) > -1) hit += 2;
          if (page.l.d.indexOf(term) > -1) hit += 2;
          if (page.l.x.indexOf(term) > -1) hit += 1;
          if (!hit) return;
          score += hit;
        }
        found.push({ score: score, page: page });
      });
      found.sort(function (a, b) {
        return b.score - a.score || String(a.page.t).localeCompare(String(b.page.t));
      });
      return found.slice(0, config.maxResults).map(function (item) {
        var page = item.page;
        return {
          title: page.t || page.u,
          url: page.u,
          description: page.d || String(page.x || "").slice(0, 160)
        };
      });
    });
  }

  function searchAlgolia(query) {
    var algolia = config.algolia;
    var fields = algolia.fields;
    return fetch(algolia.endpoint + "/1/indexes/" + encodeURIComponent(algolia.index) + "/query", {
      method: "POST",
      headers: {
        "x-algolia-application-id": algolia.appId,
        "x-algolia-api-key": algolia.key,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        query: query,
        hitsPerPage: config.maxResults,
        attributesToRetrieve: [fields.title, fields.url, fields.description]
      })
    })
      .then(function (response) {
        if (!response.ok) throw new Error("Search is not available right now.");
        return response.json();
      })
      .then(function (data) {
        return (data.hits || []).map(function (hit) {
          var url = hit[fields.url] || hit.objectID;
          return {
            title: String(hit[fields.title] || url),
            url: String(url),
            description: hit[fields.description] ? String(hit[fields.description]) : ""
          };
        });
      });
  }

  function search(query) {
    return config.provider === "algolia" ? searchAlgolia(query) : searchNative(query);
  }

  function safe(url) {
    return /^(https?:\\/\\/|\\/(?!\\/))/i.test(url);
  }

  function show(box, results, query) {
    box.textContent = "";
    if (!results.length) {
      var none = document.createElement("p");
      none.className = "fs-search-empty";
      none.textContent = "No results for \\u201c" + query + "\\u201d.";
      box.appendChild(none);
      return;
    }
    var list = document.createElement("ul");
    list.className = "fs-search-list";
    results.forEach(function (result) {
      if (!safe(result.url)) return;
      var item = document.createElement("li");
      var link = document.createElement("a");
      link.href = result.url;
      link.textContent = result.title;
      item.appendChild(link);
      if (result.description) {
        var note = document.createElement("p");
        note.textContent = result.description;
        item.appendChild(note);
      }
      list.appendChild(item);
    });
    box.appendChild(list);
  }

  Array.prototype.forEach.call(roots, function (root) {
    if (root.getAttribute("data-ready")) return;
    var input = root.querySelector("input");
    var box = root.querySelector(".fs-search-results");
    var form = root.querySelector("form");
    if (!input || !box) return;
    root.setAttribute("data-ready", "1");
    var latest = 0;
    var timer = 0;
    function run() {
      var query = input.value.trim();
      latest += 1;
      var mine = latest;
      if (query.length < 2) {
        box.textContent = "";
        return;
      }
      box.setAttribute("aria-busy", "true");
      search(query)
        .then(function (results) {
          if (mine === latest) show(box, results, query);
        })
        .catch(function () {
          if (mine !== latest) return;
          box.textContent = "";
          var problem = document.createElement("p");
          problem.className = "fs-search-error";
          problem.textContent = "Search is not available right now.";
          box.appendChild(problem);
        })
        .then(function () {
          if (mine === latest) box.removeAttribute("aria-busy");
        });
    }
    input.addEventListener("input", function () {
      clearTimeout(timer);
      timer = setTimeout(run, 200);
    });
    if (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        clearTimeout(timer);
        run();
      });
    }
    var initial = new URLSearchParams(window.location.search).get("q");
    if (initial) {
      input.value = initial;
      run();
    }
  });
}
`;
