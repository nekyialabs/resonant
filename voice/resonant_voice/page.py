"""The page on this machine (http://localhost:7871): what's loaded, who's connected,
Connect a machine, Disconnect, Pause and Resume.

It answers only this machine. It is never published to the tailnet, it checks the Host
header (so another website can't reach it through DNS tricks), and every change needs a
header a plain web form can't send (so another website can't press its buttons).
"""

from __future__ import annotations

import asyncio
from datetime import datetime

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse
from pydantic import BaseModel

from . import __version__
from .api import CardCache
from .config import Config
from .keeper import Keeper
from .keys import KeyStore

LOCAL_HOSTS = {"localhost", "127.0.0.1", "[::1]"}
LOCAL_CLIENTS = {"127.0.0.1", "::1", "testclient"}
PAGE_HEADER = "x-resonant-voice"


class ConnectBody(BaseModel):
    name: str


class KeyBody(BaseModel):
    id: str


def create_page(config: Config, keys: KeyStore, keeper: Keeper) -> FastAPI:
    app = FastAPI(title="Resonant Voice page", docs_url=None, redoc_url=None, openapi_url=None)
    card = CardCache()

    @app.middleware("http")
    async def only_here(request: Request, call_next):
        host = (request.headers.get("host") or "").rsplit(":", 1)[0].lower()
        client = request.client.host if request.client else ""
        if host not in LOCAL_HOSTS or client not in LOCAL_CLIENTS:
            return JSONResponse({"error": "this page only opens on the voice server's own machine"}, status_code=403)
        if request.method != "GET" and request.headers.get(PAGE_HEADER) != "page":
            return JSONResponse({"error": "changes come from the page only"}, status_code=403)
        return await call_next(request)

    @app.get("/", response_class=HTMLResponse)
    async def page():
        return HTMLResponse(PAGE_HTML.replace("{{name}}", config.name).replace("{{version}}", __version__))

    @app.get("/state")
    async def state():
        return {
            "name": config.name,
            "address": config.address(),
            "paused": keeper.paused,
            "card": await asyncio.to_thread(card.get),
            "memory": {"budget_mb": keeper.memory_mb, "models_mb": keeper.used_mb()},
            "models": [{**m.info(), "where": "loading" if m in keeper.loading else m.where} for m in keeper.models],
            "machines": [
                {"id": k.id, "name": k.name, "created_at": k.created_at, "last_used_at": k.last_used_at} for k in keys.keys()
            ],
        }

    @app.post("/connect")
    async def connect(body: ConnectBody):
        code, expires = keys.make_link_code(body.name)
        return {"link": f"{config.address()}/connect/{code}", "expires_at": expires,
                "until": datetime.fromtimestamp(expires).strftime("%H:%M")}

    @app.post("/disconnect")
    async def disconnect(body: KeyBody):
        return {"ok": keys.revoke(body.id)}

    @app.post("/pause")
    async def pause():
        await asyncio.to_thread(keeper.pause)
        return {"paused": True}

    @app.post("/resume")
    async def resume():
        problems = await asyncio.to_thread(keeper.resume)
        return {"paused": False, "problems": problems}

    return app


PAGE_HTML = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Resonant Voice</title>
<style>
:root{color-scheme:light dark;--bg:#f7f5f2;--fg:#2b2a28;--quiet:#77736c;--line:#e3dfd8;--card:#fff;--accent:#7a6a55}
@media(prefers-color-scheme:dark){:root{--bg:#1c1b1a;--fg:#ecebe8;--quiet:#9c978f;--line:#34322f;--card:#242321;--accent:#c9b79c}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
main{max-width:40rem;margin:3rem auto;padding:0 1.25rem}
h1{font-size:1.35rem;font-weight:600;margin:0 0 .25rem}h2{font-size:1rem;font-weight:600;margin:2rem 0 .5rem}
.quiet{color:var(--quiet)}section{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:1rem 1.1rem}
ul{list-style:none;margin:0;padding:0}li{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:.45rem 0;border-top:1px solid var(--line)}
li:first-child{border-top:0}button{font:inherit;padding:.35rem .8rem;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--fg);cursor:pointer}
button.main{background:var(--accent);border-color:var(--accent);color:var(--bg)}input{font:inherit;padding:.35rem .6rem;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--fg)}
.row{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center}.link{word-break:break-all;font-family:ui-monospace,monospace;font-size:.85rem;margin:.75rem 0 .25rem}
</style></head><body><main>
<h1>Resonant Voice</h1><p class="quiet" id="sub">{{name}} &middot; version {{version}}</p>
<h2>Graphics card</h2><section><p id="card" class="quiet">Looking&hellip;</p><ul id="models"></ul>
<div class="row" style="margin-top:.75rem"><button id="pause"></button><span class="quiet" id="pausenote"></span></div></section>
<h2>Connected machines</h2><section><ul id="machines"></ul>
<div class="row" style="margin-top:.75rem"><input id="newname" placeholder="Name, e.g. VPS" aria-label="Machine name"><button class="main" id="connect">Connect a machine</button></div>
<div id="linkbox" hidden><p class="link" id="link"></p><div class="row"><button id="copy">Copy link</button><span class="quiet" id="until"></span></div></div></section>
</main><script>
const $=id=>document.getElementById(id);
const post=(p,b)=>fetch(p,{method:'POST',headers:{'content-type':'application/json','x-resonant-voice':'page'},body:JSON.stringify(b||{})}).then(r=>r.json());
const ago=t=>{if(!t)return'not used yet';const m=Math.round((Date.now()/1000-t)/60);return m<1?'used just now':m<60?`used ${m} min ago`:m<1440?`used ${Math.round(m/60)} h ago`:`used ${Math.round(m/1440)} days ago`};
const where={card:'on the card',processor:'on the processor',parked:'parked in memory',off:'not loaded',loading:'loading onto the card'};
async function draw(){const s=await fetch('/state').then(r=>r.json());
 $('card').textContent=s.card?`${s.card.name}: ${(s.card.used_mb/1024).toFixed(1)} of ${(s.card.total_mb/1024).toFixed(1)} GB in use. Models: ${(s.memory.models_mb/1024).toFixed(1)} of ${(s.memory.budget_mb/1024).toFixed(1)} GB allowed.`:'No NVIDIA card found.';
 $('models').replaceChildren(...s.models.map(m=>{const li=document.createElement('li');li.innerHTML='<span></span><span class="quiet"></span>';li.children[0].textContent=`${m.label} (${m.job})`;li.children[1].textContent=where[m.where]||m.where;return li}));
 $('pause').textContent=s.paused?'Resume':'Pause';$('pausenote').textContent=s.paused?'Paused: the card is free, and machines hear on their own.':'';
 $('machines').replaceChildren(...(s.machines.length?s.machines.map(k=>{const li=document.createElement('li');li.innerHTML='<span><span></span> <span class="quiet"></span></span><button>Disconnect</button>';li.querySelector('span span').textContent=k.name;li.querySelector('.quiet').textContent=ago(k.last_used_at);li.querySelector('button').onclick=async()=>{await post('/disconnect',{id:k.id});draw()};return li}):[Object.assign(document.createElement('li'),{className:'quiet',textContent:'None yet.'})]));}
$('pause').onclick=async()=>{const p=$('pause').textContent==='Pause';$('pause').disabled=true;await post(p?'/pause':'/resume');$('pause').disabled=false;draw()};
$('connect').onclick=async()=>{const r=await post('/connect',{name:$('newname').value||'A machine'});$('link').textContent=r.link;$('until').textContent=`Works once, until ${r.until}. Paste it into Resonant: Settings > Hearing > Voice server.`;$('linkbox').hidden=false};
$('copy').onclick=()=>navigator.clipboard.writeText($('link').textContent).then(()=>{$('copy').textContent='Copied'});
draw();setInterval(draw,5000);
</script></body></html>
"""
