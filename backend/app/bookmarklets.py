"""Bookmarklet ``javascript:`` string builders, parameterized by backend origin.

Single source of truth shared by the macOS tray (app.desktop) and the server
``GET /bookmarklets`` page. The JS is identical to what the tray emitted before
this module existed — only the origin is now an argument:

* tray  → normal: ``_server_url()`` (https/http at 127.0.0.1:PORT)
         bridge: ``http://127.0.0.1:PLAINTEXT_PORT``
* server → both:  ``VOITTA_PUBLIC_BASE_URL`` (e.g. https://bookmarklet.voitta.ai)

``console_paste`` is the third way in, for pages that refuse both bookmarklets: the same
bridge, as one block of code for the Developer Tools console (same origin as the bridge).

Passing the tray's original origins reproduces the previous strings byte-for-byte,
so the desktop build is unchanged.
"""

from __future__ import annotations


def normal_bookmarklet(origin: str) -> str:
    """``javascript:`` URL that injects ``<script src=origin/widget.js>``.

    For ordinary pages whose CSP allows loading the widget + reaching the
    backend directly.
    """
    url = f"{origin}/widget.js"
    return (
        "javascript:(()=>{"
        f"const u='{url}';"
        "const s=document.createElement('script');"
        "if(window.trustedTypes&&window.trustedTypes.createPolicy){"
        "try{s.src=window.trustedTypes.createPolicy('voitta-inject#'+Math.random(),{createScriptURL:x=>x}).createScriptURL(u);}catch(e){s.src=u;}"
        "}else{s.src=u;}"
        "document.head.appendChild(s);"
        "})();"
    )


def bridge_bookmarklet(origin: str) -> str:
    """Bookmarklet for hardened-CSP pages (e.g. Salesforce Lightning).

    The page's ``script-src``/``connect-src`` block both loading widget.js and
    reaching the backend, so this opens a popup served from ``origin`` and
    bootstraps the widget through it via ``postMessage`` (neither ``window.open``
    nor ``postMessage`` is governed by CSP). See ``app.bridge`` for the
    relay/shim that the popup and page run.
    """
    return (
        "javascript:(()=>{"
        f"const B='{origin}';"
        # Idempotent: if the bridge is already active and its popup is still
        # open, just focus it. Re-opening would reload the popup (same window
        # name), killing the live socket and orphaning the mounted widget.
        "if(window.__voittaBridge&&window.__voittaBridgePopup&&!window.__voittaBridgePopup.closed){try{window.__voittaBridgePopup.focus();}catch(_){}return;}"
        "const p=window.open(B+'/bridge','voitta-bridge','width=440,height=680');"
        "if(!p){alert('Voitta: please allow pop-ups for this site, then click the bookmark again.');return;}"
        "window.__voittaBackendOrigin=B;window.__voittaBridgePopup=p;window.__voittaBridge=true;"
        "window.addEventListener('message',function h(e){"
        "if(e.source!==p||!e.data||e.data.v!=='voitta-bridge')return;"
        "if(e.data.t==='ready'){p.postMessage({v:'voitta-bridge',t:'hello',origin:location.origin},B);}"
        # A page whose CSP has no 'unsafe-eval' throws here: tell the window, which otherwise
        # could only guess from the silence (bookmarks saved before this line still rely on that).
        "else if(e.data.t==='boot'){window.removeEventListener('message',h);"
        "try{(0,eval)(e.data.code);}catch(x){p.postMessage({v:'voitta-bridge',t:'boot-failed',stage:'eval',error:String(x)},B);throw x;}}"
        "});"
        "})();"
    )


def console_paste(origin: str, boot_js: str, widget_js: str) -> str:
    """Code to paste into a page's Developer Tools console: the bridge without ``eval``.

    The bridge bookmarklet is handed the boot code as a string and evals it, and the boot code
    evals widget.js. A page whose CSP has no ``'unsafe-eval'`` (LinkedIn; any ``script-src
    'self'``) refuses both. Here ``boot_js`` (the variant that calls ``__voittaPasteWidget``
    instead of fetching the widget) and ``widget_js`` are literal source inside two functions,
    so nothing is evaluated from a string. The popup still carries all network traffic, and the
    handshake is the bridge bookmarklet's.
    """
    return (
        f"/* Voitta console paste, for pages that block the bookmarklets. Backend: {origin} */\n"
        "window.__voittaPasteWidget = function () {\n"
        f"{widget_js}\n"
        ';if (typeof VoittaWidget !== "undefined") window.VoittaWidget = VoittaWidget;\n'
        "};\n"
        "window.__voittaPasteBoot = function () {\n"
        f"{boot_js}\n"
        "};\n"
        "(()=>{"
        f"const B='{origin}';"
        "if(window.__voittaBridge&&window.__voittaBridgePopup&&!window.__voittaBridgePopup.closed){window.__voittaBridgePopup.focus();return 'Voitta: already running on this page';}"
        "const p=window.open(B+'/bridge','voitta-bridge','width=440,height=680');"
        "if(!p)return 'Voitta: allow pop-ups for this site, then paste again';"
        "window.__voittaBackendOrigin=B;window.__voittaBridgePopup=p;window.__voittaBridge=true;"
        "window.addEventListener('message',function h(e){"
        "if(e.source!==p||!e.data||e.data.v!=='voitta-bridge')return;"
        "if(e.data.t==='ready')p.postMessage({v:'voitta-bridge',t:'hello',origin:location.origin},B);"
        "else if(e.data.t==='boot'){window.removeEventListener('message',h);window.__voittaPasteBoot();}"
        "});"
        "return 'Voitta: starting through the bridge window\u2026';"
        "})();\n"
    )
