// GET /docs — self-contained, zero-CDN interactive API explorer generated
// straight from the live OpenAPI 3.1 document and styled from the deployment's
// site-config (matching the origin root front door; neutral defaults when
// unconfigured). Every GET endpoint can be tried live with editable parameters,
// Accept-header content negotiation, and a copyable curl command.
import type { Env } from "./types.js";
import { openapiDocument } from "./openapi.js";
import { stableOrigin } from "./deployment.js";

function esc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

interface SiteBranding {
  title?: string;
  branding?: {
    primaryColor?: string;
    darkPrimaryColor?: string;
    fontCss?: string;
    themeLight?: Record<string, string>;
    themeDark?: Record<string, string>;
  };
}

export async function docsEndpoint(req: Request, env: Env, url: URL): Promise<Response> {
  const origin = stableOrigin(env, url);
  let cfg: SiteBranding = {};
  try {
    const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'site_config'").first() as { value: string } | null;
    if (row?.value) cfg = JSON.parse(row.value) as SiteBranding;
  } catch { /* neutral defaults */ }

  const title = cfg.title || url.hostname;
  const b = cfg.branding ?? {};
  const light = { paper: "#ffffff", paperRaised: "#f6f6f4", ink: "#16181d", inkMuted: "#6b7280", rule: "#e2e3df", ...(b.themeLight ?? {}) };
  const dark = { paper: "#0f1115", paperRaised: "#1a1d23", ink: "#f2f3f5", inkMuted: "#8b919c", rule: "#2a2f38", ...(b.themeDark ?? {}) };
  const accent = b.primaryColor ?? light.ink;
  const accentDark = b.darkPrimaryColor ?? accent;
  const fontCss = b.fontCss ? `<link rel="stylesheet" href="${esc(b.fontCss)}">` : "";
  const specJson = JSON.stringify(openapiDocument(origin)).replace(/</g, "\\u003c");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(title)} — API Explorer</title>
<script>var s=null;try{s=localStorage.getItem("theme")}catch(e){}if(s==="dark"||((!s||s==="system")&&matchMedia("(prefers-color-scheme:dark)").matches))document.documentElement.classList.add("dark")</script>
${fontCss}
<style>
  :root{--bg:${light.paper};--bg2:${light.paperRaised};--ink:${light.ink};--muted:${light.inkMuted};--rule:${light.rule};--accent:${accent};--get:#0f766e;--post:#1d4ed8;--put:#b45309;}
  html.dark{--bg:${dark.paper};--bg2:${dark.paperRaised};--ink:${dark.ink};--muted:${dark.inkMuted};--rule:${dark.rule};--accent:${accentDark};--get:#2dd4bf;--post:#60a5fa;--put:#fbbf24;color-scheme:dark;}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.55 system-ui,-apple-system,sans-serif}
  header{position:sticky;top:0;z-index:20;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--rule)}
  .bar{max-width:64rem;margin:0 auto;padding:0.75rem 1.25rem;display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap}
  .bar a{color:var(--ink);text-decoration:none;font-weight:600}
  .bar a:hover{color:var(--accent)}
  .bar-end{display:flex;align-items:center;gap:0.75rem;font-size:13px}
  .bar-end a{font-weight:500;color:var(--muted)}
  .btn{padding:0.35rem 0.7rem;border:1px solid var(--rule);border-radius:0.375rem;background:var(--bg2);color:var(--ink);cursor:pointer;font:inherit;font-size:13px}
  .btn:hover{border-color:var(--accent);color:var(--accent)}
  .btn-primary{background:var(--accent);color:#fff;border-color:var(--accent)}
  .btn-primary:hover{opacity:0.9;color:#fff}
  main{max-width:64rem;margin:0 auto;padding:1.75rem 1.25rem 4rem}
  h1{margin:0 0 0.35rem;font-size:1.6rem;letter-spacing:-0.02em}
  .lede{margin:0 0 1.25rem;color:var(--muted);max-width:48rem}
  .filter{width:100%;max-width:24rem;padding:0.5rem 0.75rem;border:1px solid var(--rule);border-radius:0.5rem;background:var(--bg2);color:var(--ink);font:inherit;margin-bottom:1.5rem}
  h2{margin:1.75rem 0 0.75rem;font-size:0.8rem;text-transform:uppercase;letter-spacing:0.08em;color:var(--muted)}
  details.op{border:1px solid var(--rule);border-radius:0.5rem;margin-bottom:0.5rem;background:var(--bg2);overflow:hidden}
  summary{display:flex;align-items:center;gap:0.75rem;padding:0.65rem 0.85rem;cursor:pointer;list-style:none;flex-wrap:wrap}
  summary::-webkit-details-marker{display:none}
  .m{display:inline-block;min-width:3.2rem;text-align:center;font:600 11px/1.6 ui-monospace,Menlo,monospace;border-radius:0.25rem;padding:0.1rem 0.4rem;color:#fff}
  .m-get{background:var(--get)} .m-post{background:var(--post)} .m-put{background:var(--put)}
  .p{font:600 13px ui-monospace,Menlo,monospace;word-break:break-all}
  .s{color:var(--muted);font-size:13px;flex:1;min-width:12rem}
  .op-body{border-top:1px solid var(--rule);padding:0.85rem;background:var(--bg)}
  .desc{margin:0 0 0.75rem;color:var(--muted);font-size:13px}
  .params{display:grid;grid-template-columns:repeat(auto-fill,minmax(14rem,1fr));gap:0.6rem;margin-bottom:0.75rem}
  label.fld{display:flex;flex-direction:column;gap:0.2rem;font-size:12px;color:var(--muted)}
  label.fld input,label.fld select{padding:0.4rem 0.55rem;border:1px solid var(--rule);border-radius:0.375rem;background:var(--bg2);color:var(--ink);font:13px ui-monospace,Menlo,monospace}
  .actions{display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap;margin-bottom:0.6rem}
  pre{margin:0.5rem 0 0;padding:0.75rem;border-radius:0.375rem;background:var(--bg2);border:1px solid var(--rule);overflow:auto;max-height:22rem;font:12px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-word}
  .status{font:600 12px ui-monospace,Menlo,monospace;padding:0.15rem 0.45rem;border-radius:0.25rem;background:var(--bg2);border:1px solid var(--rule)}
  :focus-visible{outline:2px solid var(--accent);outline-offset:2px}
</style>
</head>
<body>
<header><div class="bar">
  <a href="/">${esc(title)} · API Explorer</a>
  <div class="bar-end">
    <a href="/openapi.json">openapi.json</a>
    <a href="/asyncapi.json">asyncapi.json</a>
    <a href="/conformance">conformance</a>
    <button type="button" class="btn" id="theme-btn">Theme</button>
  </div>
</div></header>
<main>
  <h1>${esc(title)} API</h1>
  <p class="lede">Interactive explorer generated live from <code>/openapi.json</code>. Expand any endpoint to inspect parameters, copy a <code>curl</code> command, or try GET requests directly against this deployment.</p>
  <input class="filter" id="filter" type="search" placeholder="Filter endpoints (e.g. registers, sparql, search, dcat)…" aria-label="Filter endpoints">
  <div id="ops"></div>
</main>
<script id="openapi-spec" type="application/json">${specJson}</script>
<script>
(function(){
  var spec = JSON.parse(document.getElementById("openapi-spec").textContent);
  var origin = location.origin;
  var root = document.getElementById("ops");
  var GROUPS = [
    ["Registers & concepts", function(p){ return /^\\/v1\\/(registers|concepts|editions|sources|item)/.test(p) || p.indexOf("/id/")===0; }],
    ["Search & Ask", function(p){ return /^\\/v1\\/(search|suggest|ask|alignment)/.test(p); }],
    ["SPARQL & linked data", function(p){ return /^\\/(sparql|dcat|prov|profile|ontologies)/.test(p); }],
    ["Agents & discovery", function(p){ return /^\\/(mcp|llms|openapi|asyncapi|docs|healthz|$)/.test(p) && p!=="/v1/proposals"; }],
    ["Trust & credentials", function(p){ return /^\\/v1\\/(keys|entities)/.test(p) || p==="/conformance" || p.indexOf("/credentials")>=0 || p.indexOf("/attestations")>=0 || p.indexOf("/verify")>=0; }],
    ["Editorial & admin", function(){ return true; }],
  ];
  var buckets = GROUPS.map(function(g){ return { name: g[0], test: g[1], items: [] }; });
  Object.entries(spec.paths || {}).forEach(function(pair){
    var path = pair[0], methods = pair[1];
    ["get","post","put","delete"].forEach(function(m){
      if (!methods[m]) return;
      var op = methods[m];
      for (var i=0;i<buckets.length;i++){
        if (buckets[i].test(path)){ buckets[i].items.push({ method: m, path: path, op: op }); break; }
      }
    });
  });

  function buildUrl(path, inputs){
    var p = path;
    var qs = [];
    inputs.forEach(function(inp){
      var v = inp.value.trim();
      if (!v) return;
      if (inp.dataset.in === "path") p = p.replace("{" + inp.dataset.name + "}", encodeURIComponent(v));
      else qs.push(encodeURIComponent(inp.dataset.name) + "=" + encodeURIComponent(v));
    });
    return p + (qs.length ? "?" + qs.join("&") : "");
  }

  function render(filterText){
    root.textContent = "";
    var q = (filterText || "").toLowerCase();
    buckets.forEach(function(b){
      var items = b.items.filter(function(it){
        return !q || it.path.toLowerCase().indexOf(q)>=0 || (it.op.summary||"").toLowerCase().indexOf(q)>=0;
      });
      if (!items.length) return;
      var h = document.createElement("h2");
      h.textContent = b.name;
      root.appendChild(h);
      items.forEach(function(it){
        var d = document.createElement("details");
        d.className = "op";
        var s = document.createElement("summary");
        var badge = document.createElement("span");
        badge.className = "m m-" + it.method;
        badge.textContent = it.method.toUpperCase();
        var pe = document.createElement("span");
        pe.className = "p";
        pe.textContent = it.path;
        var se = document.createElement("span");
        se.className = "s";
        se.textContent = it.op.summary || "";
        s.append(badge, pe, se);
        d.appendChild(s);

        var body = document.createElement("div");
        body.className = "op-body";
        if (it.op.description){
          var dp = document.createElement("p");
          dp.className = "desc";
          dp.textContent = it.op.description;
          body.appendChild(dp);
        }
        var inputs = [];
        var params = it.op.parameters || [];
        var acceptSel = null;
        if (params.length || it.method === "get"){
          var grid = document.createElement("div");
          grid.className = "params";
          params.forEach(function(pr){
            var lbl = document.createElement("label");
            lbl.className = "fld";
            lbl.textContent = pr.name + (pr.required ? " *" : "") + " (" + pr.in + ")";
            var inp = document.createElement("input");
            inp.dataset.name = pr.name;
            inp.dataset.in = pr.in;
            inp.placeholder = pr.description || "";
            inputs.push(inp);
            lbl.appendChild(inp);
            grid.appendChild(lbl);
          });
          if (it.method === "get"){
            var al = document.createElement("label");
            al.className = "fld";
            al.textContent = "Accept header";
            acceptSel = document.createElement("select");
            ["application/json","application/ld+json","text/turtle","text/csv","text/plain","application/atom+xml"].forEach(function(mt){
              var o = document.createElement("option");
              o.value = mt; o.textContent = mt;
              acceptSel.appendChild(o);
            });
            al.appendChild(acceptSel);
            grid.appendChild(al);
          }
          body.appendChild(grid);
        }

        var actions = document.createElement("div");
        actions.className = "actions";
        var statusEl = document.createElement("span");
        statusEl.className = "status";
        statusEl.hidden = true;
        var out = document.createElement("pre");
        out.hidden = true;
        var curlEl = document.createElement("pre");
        function updateCurl(){
          var u = origin + buildUrl(it.path, inputs);
          var hdr = acceptSel ? " -H 'Accept: " + acceptSel.value + "'" : "";
          var meth = it.method === "get" ? "" : " -X " + it.method.toUpperCase();
          curlEl.textContent = "curl -s" + meth + hdr + " '" + u + "'";
        }
        inputs.forEach(function(inp){ inp.addEventListener("input", updateCurl); });
        if (acceptSel) acceptSel.addEventListener("change", updateCurl);
        updateCurl();

        if (it.method === "get"){
          var run = document.createElement("button");
          run.type = "button";
          run.className = "btn btn-primary";
          run.textContent = "Try it";
          run.addEventListener("click", async function(){
            var target = buildUrl(it.path, inputs);
            if (/\\{[^}]+\\}/.test(target)){ statusEl.hidden=false; statusEl.textContent="fill path parameter(s)"; return; }
            run.disabled = true; statusEl.hidden = false; statusEl.textContent = "fetching…";
            try {
              var res = await fetch(target, { headers: acceptSel ? { accept: acceptSel.value } : {} });
              statusEl.textContent = "HTTP " + res.status + " · " + (res.headers.get("content-type") || "");
              var txt = await res.text();
              try { txt = JSON.stringify(JSON.parse(txt), null, 2); } catch {}
              out.textContent = txt.slice(0, 16000) + (txt.length > 16000 ? "\\n…(truncated)" : "");
              out.hidden = false;
            } catch (e) {
              statusEl.textContent = "Error: " + e.message;
            } finally { run.disabled = false; }
          });
          actions.appendChild(run);
        }
        var copy = document.createElement("button");
        copy.type = "button";
        copy.className = "btn";
        copy.textContent = "Copy curl";
        copy.addEventListener("click", function(){
          navigator.clipboard?.writeText(curlEl.textContent);
          copy.textContent = "Copied";
          setTimeout(function(){ copy.textContent = "Copy curl"; }, 1200);
        });
        actions.append(copy, statusEl);
        body.append(actions, curlEl, out);
        d.appendChild(body);
        root.appendChild(d);
      });
    });
  }
  render("");
  document.getElementById("filter").addEventListener("input", function(e){ render(e.target.value); });
  document.getElementById("theme-btn").addEventListener("click", function(){
    var dark = document.documentElement.classList.toggle("dark");
    try { localStorage.setItem("theme", dark ? "dark" : "light"); } catch(e){}
  });
})();
</script>
</body>
</html>`;

  return new Response(req.method === "HEAD" ? null : html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
      "access-control-allow-origin": "*",
    },
  });
}
