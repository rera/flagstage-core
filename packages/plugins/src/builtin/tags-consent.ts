/**
 * The inline script that sets Google Consent Mode v2 before any Google tag
 * runs. It sets the signals to what the visitor has agreed to, which is the
 * site's default until they choose, then updates them whenever the choice
 * changes. Flagstage's `marketing` category decides `ad_storage`,
 * `ad_user_data`, and `ad_personalization`. Its `analytics` category decides
 * `analytics_storage`.
 */
export function googleConsentModeSource(optOut: boolean): string {
  return [
    "(function(){",
    "var d=window.dataLayer=window.dataLayer||[];",
    "function g(){d.push(arguments)}",
    `var base={analytics:${optOut},marketing:${optOut}};`,
    "var stored={};",
    'try{stored=JSON.parse(localStorage.getItem("flagstage:consent")||"{}")||{}}catch(e){}',
    'function pick(v,c){return typeof v[c]==="boolean"?v[c]:base[c]}',
    'function signals(v){var a=pick(v,"analytics")?"granted":"denied";var m=pick(v,"marketing")?"granted":"denied";return{analytics_storage:a,ad_storage:m,ad_user_data:m,ad_personalization:m}}',
    'g("consent","default",signals({}));',
    'if(Object.keys(stored).length>0)g("consent","update",signals(stored));',
    'document.addEventListener("flagstage:consent",function(e){g("consent","update",signals(e.detail||{}))});',
    "})();"
  ].join("");
}
