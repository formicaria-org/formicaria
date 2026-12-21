#!/usr/bin/env python3
"""**Usability checks: formicaria's browser, used as different people use it** (2026-11-17; the owner:
*"run proper usability checks simulating different sorts of users"*, after Settings and updates had
become unreachable in a browser set up by an older version).

`ci/browser-check.py` measures the kit against plain Firefox; this walks it as people do, each in a
profile of its own (never the owner's), against a real server with its own settings and vault:

- **A returning user whose ant is tucked in Firefox's Extensions menu** — the state an older version
  left one person's browser in, with Settings, Privacy and updates then out of reach on formicaria's
  pages (their address row is hidden). The ant must come back to the tab row by itself.
- **A new person on their first day** — Notes, the new tab's choices, the ant's panel, Settings with
  updates, Privacy, Save media.
- **Someone who saved a page and reads it later** — its copy must open as a page, not a download.
- **A keyboard user** — the new tab's field takes words and goes, without the mouse.
- **Someone who counts on the protections** — the privacy test site (`ci/privacy_site.py`): trackers
  refused, GPC sent, tracking parts stripped, strict's fingerprinting protection, encrypted lookups.
- **Someone reading papers with a note beside them** — one press opens the panel, the note in it stays
  as it is from tab to tab, on any side; the same press closes it.
- **Someone adding a paper to their reading list** — an untitled list found by the chooser's search
  first, by its first line, and offered again before a word is typed.
- **Someone downloading a whole dataset** — a zip the site builds as it sends must arrive whole
  through the download question, kept in Downloads or in formicaria, and the pressed choice shows.
- **Someone who just updated** — the browser still holds the previous release's kit; at the first
  start the new kit must be in place, Settings in the tab row, nothing waiting for another restart.

Prints each check and its result; exits 1 if any failed. Run: `pixi run usability-check`.
"""
import base64
import importlib.util
import json
import re
import os
import shutil
import subprocess
import sys
import time
import traceback
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("browser_check", ROOT / "ci" / "browser-check.py")
bc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bc)

ANT = "browser_formicaria-org_github_io-browser-action"
ADDON = "browser@formicaria-org.github.io"
SERVER = bc.SERVER
results: list[tuple[str, str, bool, str]] = []


def check(who: str, what: str, ok: bool, why: str = "") -> None:
    results.append((who, what, bool(ok), why))
    print(f"usability: {'ok  ' if ok else 'FAIL'} [{who}] {what}{'' if ok else ' — ' + why}", flush=True)


def launch(ff: Path, profile: Path, url: str, prefs: str = "") -> "bc.Marionette":
    if profile.exists():
        shutil.rmtree(profile)
    profile.mkdir(parents=True)
    # Silent (the owner, 2026-11-28: *"sometimes like now I hear a weird old modem like sound"*): the
    # music player's test tones and the video pages play at volume nought, still playing, so the checks
    # of what plays hold and nothing reaches the person's speakers.
    (profile / "user.js").write_text('user_pref("dom.disable_open_during_load", false);\n'
                                     'user_pref("media.volume_scale", "0.0");\n' + prefs)
    subprocess.Popen(
        [str(ff / "firefox"), "--headless", "--marionette", "-remote-allow-system-access", "--no-remote",
         "--name", "formicaria-check", "--profile", str(profile), url],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    m = bc.Marionette()
    m.cmd("WebDriver:NewSession", {"capabilities": {}})
    # **Stand in formicaria's own tab, once the start has settled.** Privacy extensions open a tab
    # when installed and the kit closes it; a session standing in it lost its window ("browsing
    # context has been discarded") — twice on 2026-11-17, in two personas.
    for _ in range(30):
        time.sleep(0.5)
        try:
            hs = m.cmd("WebDriver:GetWindowHandles")
            hs = hs["value"] if isinstance(hs, dict) else hs
            for h in hs:
                m.cmd("WebDriver:SwitchToWindow", {"handle": h})
                if m.cmd("WebDriver:GetCurrentURL")["value"].startswith(SERVER):
                    return m
        except RuntimeError:
            continue
    return m


def chrome(m, script: str):
    m.cmd("Marionette:SetContext", {"value": "chrome"})
    try:
        return m.cmd("WebDriver:ExecuteScript", {"args": [], "script": script})["value"]
    finally:
        m.cmd("Marionette:SetContext", {"value": "content"})


def click_in_window(m, selector: str) -> str:
    """Click an element of the browser's own window (its toolbars) the way a mouse does."""
    m.cmd("Marionette:SetContext", {"value": "chrome"})
    try:
        el = m.cmd("WebDriver:FindElement", {"using": "css selector", "value": selector})["value"]
        m.cmd("WebDriver:ElementClick", {"id": next(iter(el.values()))})
        return "pressed"
    except RuntimeError as e:
        return f"could not click: {e}"[:300]
    finally:
        m.cmd("Marionette:SetContext", {"value": "content"})


def content(m, script: str, wait_ms: int = 0):
    if wait_ms:
        time.sleep(wait_ms / 1000)
    return m.cmd("WebDriver:ExecuteScript", {"args": [], "script": script})["value"]


LAYOUT_GUARD = (Path(__file__).parent / "layout-guard.js").read_text()


MENU_GUARD = (Path(__file__).parent / "menu-guard.js").read_text()


def layout(m, who: str, where: str) -> list:
    """**The layout guard** (`ci/layout-guard.js`, 2026-11-23) on the screen as it is: every control
    on the screen and uncovered, the line being typed visible. One check per screen it is run on.
    Then **the menu guard** (`ci/menu-guard.js`, 2026-11-29): every button there that opens something
    opens it beside itself, lined up with it, and closes it again. So a button added anywhere these
    walks go is checked without anyone remembering to."""
    problems = content(m, LAYOUT_GUARD) or []
    check(who, f"{where}: every control is on the screen and uncovered", not problems, "; ".join(problems[:6]))
    menus = menu_guard(m)
    check(who, f"{where}: every menu opens beside its button", not menus, "; ".join(menus[:6]))
    return problems


def menu_guard(m) -> list:
    """`ci/menu-guard.js` in the page: it presses buttons and waits for what they open."""
    m.cmd("WebDriver:SetTimeouts", {"script": 60000})
    try:
        r = m.cmd("WebDriver:ExecuteAsyncScript", {"args": [], "scriptTimeout": 60000, "script":
                  "const done = arguments[arguments.length - 1]; (function () {" + MENU_GUARD + "})().then(done, (e) => done(['the menu guard failed: ' + e]));"})
    except RuntimeError as e:
        # The press left the page: a button that says it opens something beside it went elsewhere.
        if "unloaded" not in str(e) and "discarded" not in str(e):
            raise
        time.sleep(3)
        which = content(m, "try { const n = sessionStorage.getItem('fm-menu-guard'); sessionStorage.removeItem('fm-menu-guard'); return n; } catch (e) { return null; }")
        return [f"“{which or 'a button'}”: pressing it left the page ({content(m, 'return location.pathname')})"]
    v = r.get("value") if isinstance(r, dict) else r
    return v or []


def goto(m, url: str, settle: float = 4):
    m.cmd("WebDriver:Navigate", {"url": url})
    time.sleep(settle)


def wait_for(m, script: str, secs: int = 15):
    """Run `script` in the page until it answers something truthy, or `secs` pass."""
    v = None
    for _ in range(secs * 2):
        try:
            v = content(m, script)
        except Exception:  # noqa: BLE001 - the page may be navigating
            v = None
        if v:
            return v
        time.sleep(0.5)
    return v


ANT_STATE = """
  const CUI = window.CustomizableUI;
  const at = CUI.getPlacementOfWidget('%s');
  const el = document.getElementById('%s');
  const r = el ? el.getBoundingClientRect() : null;
  return { area: at ? at.area : null, visible: !!r && r.width > 0 && r.height > 0,
           navHidden: getComputedStyle(document.getElementById('nav-bar')).display === 'none',
           marked: document.documentElement.hasAttribute('formicaria-page'),
           at: window.gBrowser.selectedBrowser.currentURI.spec };
""" % (ANT, ANT)


def returning_user(ff: Path, work: Path) -> None:
    who = "returning user, ant in the Extensions menu"
    # The placements an older version left: the ant inside the Extensions menu.
    state = {
        "placements": {
            "unified-extensions-area": [ANT],
            "nav-bar": ["back-button", "forward-button", "stop-reload-button", "urlbar-container",
                        "downloads-button", "unified-extensions-button"],
            "TabsToolbar": ["tabbrowser-tabs", "new-tab-button", "alltabs-button"],
        },
        "seen": [ANT], "dirtyAreaCache": ["nav-bar", "TabsToolbar", "unified-extensions-area"],
        "currentVersion": 23, "newElementCount": 2,
    }
    prefs = (
        f'user_pref("browser.uiCustomization.state", {json.dumps(json.dumps(state))});\n'
        'user_pref("formicaria.toolbar.trimmed", true);\nuser_pref("formicaria.toolbar.trimmed2", true);\n'
    )
    m = launch(ff, work / "profile-returning", f"{SERVER}/f/group/Library", prefs)
    try:
        s = {}
        for _ in range(40):
            s = chrome(m, ANT_STATE)
            if s.get("area") == "TabsToolbar" and s.get("visible") and s.get("navHidden"):
                break
            time.sleep(0.5)
        check(who, "the ant is back in the tab row", s.get("area") == "TabsToolbar", f"it is in {s.get('area')}")
        check(who, "the ant can be seen on a formicaria page", s.get("visible") is True and s.get("navHidden") is True,
              f"{s}")
    finally:
        m.cmd("WebDriver:DeleteSession")
        bc.stop(ff)


def new_person(ff: Path, work: Path) -> None:
    who = "new person, first day"
    m = launch(ff, work / "profile-new", f"{SERVER}/f/group/Library")
    try:
        time.sleep(6)
        s = chrome(m, ANT_STATE)
        check(who, "the ant is first in the tab row, in view", s.get("area") == "TabsToolbar" and s.get("visible"), f"{s}")
        title = wait_for(m, "return document.title.includes('Notes') && document.title")
        check(who, "Notes opens", bool(title), f"title {content(m, 'return document.title')}")

        # The new tab: what + offers.
        goto(m, f"{SERVER}/f/new")
        names = wait_for(m, "const b=[...document.querySelectorAll('[aria-label=features] button')].map(x=>x.textContent.trim()); return b.length?b:null") or []
        for want in ["New note", "Notes", "Tasks", "Agenda", "Food journal", "Music", "Videos", "Discussions", "Collaboration"]:
            check(who, f"+ offers {want}", any(want in n for n in names), f"offered: {names}")
        field = content(m, "return document.activeElement && document.activeElement.getAttribute('aria-label')")
        check("keyboard user", "the new tab's field has the focus", field == "a note, a web address or a search", f"focus on {field}")

        # The ant's panel, as the extension shows it.
        host = chrome(m, f"return WebExtensionPolicy.getByID('{ADDON}')?.mozExtensionHostname")
        if host:
            goto(m, f"moz-extension://{host}/launcher.html", 3)
            rows = wait_for(m, "const t=document.body.innerText; return t.length>3?t:null") or ""
            for want in ["Save media on this page", "New private window", "Help"]:
                check(who, f"the ant's panel offers {want}", want in rows, f"panel: {rows[:200]!r}")
            # Lean (2026-11-29): Settings is ⚙ in the tab row, and Privacy is inside it.
            for gone in ["Privacy", "Settings"]:
                check(who, f"the ant's panel leaves {gone} to Settings", gone not in rows.split("\n"), f"panel: {rows[:200]!r}")
        else:
            check(who, "formicaria's add-on is installed", False, "no add-on")

        # **Settings from the window's top right, on every tab** (owner, 2026-11-18): from a note's tab, a
        # view's and a web page's, the button at the right end of the tab row is pressed, as a person
        # would, and Settings must be the tab shown.
        for where in [f"{SERVER}/f/group/Library", f"{SERVER}/f/agenda", "https://en.wikipedia.org/wiki/Ant"]:
            goto(m, where, 5)
            seen = chrome(m, """
              const gb = window.gBrowser;
              gb.selectedTab = gb.tabs.find(t => t.linkedBrowser.currentURI.spec.startsWith(%s)) ?? gb.selectedTab;
              const b = document.getElementById('formicaria-settings');
              if (!b) return 'no button';
              const r = b.getBoundingClientRect();
              if (!(r.width > 0 && r.height > 0)) return 'not drawn';
              return 'drawn';""" % json.dumps(where))
            if seen == "drawn":
                # **Clicked as a mouse clicks** (Marionette's element click, in the window): a toolbar
                # button acts on the *command* a real click makes, which a script's `click()` does not.
                seen = click_in_window(m, "#formicaria-settings")
            time.sleep(3)
            shown = chrome(m, "return window.gBrowser.selectedBrowser.currentURI.spec")
            why = ""
            if not shown.startswith(f"{SERVER}/f/settings"):
                # What the button's handler saw: formicaria's address (from the home page) and what the
                # startup script reported.
                why = chrome(m, """
                  const home = Services.prefs.getStringPref('browser.startup.homepage', '');
                  const errs = Services.console.getMessageArray()
                    .map(x => x.message || String(x)).filter(x => /formicaria|Settings|SETTINGS|openSettings/.test(x)).slice(-4);
                  return 'home=' + home + ' | ' + errs.join(' || ');""")
            check(who, f"Settings at the top right opens from {where.split('/')[-1]}",
                  seen == "pressed" and shown.startswith(f"{SERVER}/f/settings"), f"{seen}; shown {shown}; {why}"[:900])
        n = chrome(m, f"return window.gBrowser.tabs.filter(t => t.linkedBrowser.currentURI.spec.startsWith('{SERVER}/f/settings')).length")
        check(who, "Settings pressed three times is one tab", n == 1, f"{n} Settings tabs")

        # Settings: its categories, and updates.
        goto(m, f"{SERVER}/f/settings", 6)
        cats = wait_for(m, "const t=document.body.innerText; return t.includes('About')?t:null") or ""
        for want in ["Privacy", "About & updates"]:
            check(who, f"Settings has {want}", want in cats, f"settings text starts {cats[:160]!r}")
        about = content(m, """const b=[...document.querySelectorAll('button')].find(x=>/About & updates/.test(x.textContent)); if(b) b.click(); return !!b;""")
        time.sleep(2)
        text = content(m, "return document.body.innerText")
        check(who, "About & updates says the version", about and "version" in text.lower(), f"{text[:200]!r}")

        # Privacy.
        goto(m, f"{SERVER}/f/privacy", 4)
        sw = wait_for(m, "const s=[...document.querySelectorAll('[role=switch]')].map(x=>x.getAttribute('aria-label')); return s.length?s:null") or []
        for want in ["Block trackers", "Block ads", "Refuse cookie pop-ups", "Clean tracking links", "More sites", "DuckDuckGo's protections too"]:
            check(who, f"Privacy has the switch “{want}”", want in sw, f"switches: {sw}")

        # Save media, with a page's embedded video.
        c = [{"url": "https://www.youtube.com/watch?v=AbCdEf12345", "kind": "player", "label": "YouTube video: Leafcutters"}]
        frag = json.dumps({"page": "https://news.example/ants", "c": c})
        goto(m, f"{SERVER}/f/media#{urllib.request.quote(frag)}", 4)
        listed = wait_for(m, "return document.body.innerText.includes('YouTube video: Leafcutters')")
        check(who, "Save media lists the page's embedded video", bool(listed), content(m, "return document.body.innerText")[:200])
    finally:
        m.cmd("WebDriver:DeleteSession")
        bc.stop(ff)


def tabs_now(m) -> list:
    return chrome(m, "return window.gBrowser.tabs.map(t => t.linkedBrowser.currentURI.spec)")


def opening_on_a_second_day(ff: Path) -> None:
    """Opened as the launcher opens it (through the server, on formicaria's own profile), closed,
    and opened again the next day: how long until the notes show, and how many tabs of them."""
    who = "opening formicaria, then again the next day"
    for day in ("first", "second"):
        t0 = time.time()
        bc.post("/api/browser_open")
        m = bc.Marionette()
        m.cmd("WebDriver:NewSession", {"capabilities": {}})
        seen = []
        for _ in range(120):
            seen = tabs_now(m)
            notes = [u for u in seen if "/f/home" in u or "/f/group/Library" in u or u.rstrip("/") == SERVER]
            if notes:
                break
            time.sleep(0.25)
        took = time.time() - t0
        time.sleep(6)  # what else opens by itself, does so by now
        seen = tabs_now(m)
        notes = [u for u in seen if "/f/home" in u or "/f/group/Library" in u or u.rstrip("/") == SERVER]
        check(who, f"{day} day: the notes show within 5 s", took < 5, f"{took:.1f} s")
        print(f"usability: [{who}] {day} day: notes in {took:.1f} s; tabs {seen}")
        check(who, f"{day} day: one tab of the notes, nothing unasked", len(notes) == 1 and len(seen) == 1, f"tabs: {seen}")
        try:
            m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
        except Exception:  # noqa: BLE001 - the connection goes with the browser
            pass
        for _ in range(60):
            if not bc.procs_under(ff):
                break
            time.sleep(0.5)
        bc.stop(ff)


def left_on_settings(ff: Path) -> None:
    """**A session that ended on Settings alone** (2026-11-21, on a laptop: every start showed
    Settings alone, the notes never opened, and closing Settings closed the last tab, which ends the
    program). Left so, opened again: the notes must open beside it, and closing Settings must leave
    them open."""
    who = "someone whose last session ended on Settings alone"
    # The notes: Home since the shell (2026-11-22), or a section's page.
    is_notes = lambda u: "/f/home" in u or "/f/group/" in u or u.rstrip("/") == SERVER  # noqa: E731
    settings = f"{SERVER}/f/settings"

    def quit_browser(m) -> None:
        try:
            m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
        except Exception:  # noqa: BLE001 - the connection goes with the browser
            pass
        for _ in range(60):
            if not bc.procs_under(ff):
                break
            time.sleep(0.5)
        bc.stop(ff)

    bc.post("/api/browser_open")
    m = bc.Marionette()
    m.cmd("WebDriver:NewSession", {"capabilities": {}})
    for _ in range(80):
        if tabs_now(m):
            break
        time.sleep(0.25)
    # After the start's own look (four seconds in), so it cannot add a tab to the one being set up.
    time.sleep(6)
    chrome(m, """for (const t of [...gBrowser.tabs]) if (t !== gBrowser.selectedTab) gBrowser.removeTab(t);
                 return true;""")
    goto(m, settings, 3)
    left = tabs_now(m)
    check(who, "set up: one tab, Settings", left == [settings], f"tabs: {left}")
    quit_browser(m)

    bc.post("/api/browser_open")
    m = bc.Marionette()
    m.cmd("WebDriver:NewSession", {"capabilities": {}})
    seen: list = []
    for _ in range(60):  # the startup script looks four seconds after the session came back
        seen = tabs_now(m)
        if any(is_notes(u) for u in seen):
            break
        time.sleep(0.25)
    check(who, "the next start opens the notes beside the Settings it left",
          any(is_notes(u) for u in seen) and settings in seen, f"tabs: {seen}")
    # Settings closed as a person closes a tab.
    chrome(m, f"""const t = [...gBrowser.tabs].find((x) => x.linkedBrowser.currentURI.spec === {json.dumps(settings)});
                  if (t) gBrowser.removeTab(t); return !!t;""")
    time.sleep(2)
    after = tabs_now(m) if bc.procs_under(ff) else []
    check(who, "closing Settings leaves the notes open, and the program with them",
          any(is_notes(u) for u in after) and settings not in after, f"tabs: {after}")
    quit_browser(m)


def update_bar(ff: Path) -> None:
    """**A newer formicaria, offered above every tab** (2026-11-21: a person on Settings alone never
    saw the notes' update line). The browser's own bar, handed what the server says when a newer
    version can be installed here: it shows over a web page or Settings, *Update* brings a tab of the
    notes forward and starts the one press there, *Later* puts it away for that version."""
    who = "someone on a page that is not the notes, with an update out"
    bc.post("/api/browser_open")
    m = bc.Marionette()
    m.cmd("WebDriver:NewSession", {"capabilities": {}})
    for _ in range(80):
        if tabs_now(m):
            break
        time.sleep(0.25)
    goto(m, f"{SERVER}/f/settings", 3)
    offer = {"available": "v99.0.0", "current": "v0.60.3", "can_install": True}
    probe = """
      const box = window.gNotificationBox;
      const n = box && box.getNotificationWithValue('formicaria-update');
      if (!n) return null;
      const all = [...n.querySelectorAll('button'), ...(n.shadowRoot ? n.shadowRoot.querySelectorAll('button') : [])];
      return { text: (n.messageText && n.messageText.textContent) || n.getAttribute('message') || n.textContent || '',
               buttons: all.map(b => (b.label || b.textContent || '').trim()).filter(Boolean) };"""
    chrome(m, "Services.prefs.clearUserPref('formicaria.update.later'); "
              f"return window.formicariaUpdateShow({json.dumps(offer)}).then(() => true)")
    bar = chrome(m, probe)
    check(who, "the browser's bar offers it over Settings", bool(bar) and "v99.0.0" in json.dumps(bar), str(bar))
    check(who, "with Update and Later", bool(bar) and {"Update", "Later"} <= set(bar.get("buttons", [])), str(bar))
    # Update, pressed as a person presses it: the notes come forward and take the one press.
    pressed = chrome(m, """
      const n = window.gNotificationBox.getNotificationWithValue('formicaria-update');
      const all = [...n.querySelectorAll('button'), ...(n.shadowRoot ? n.shadowRoot.querySelectorAll('button') : [])];
      const b = all.find(x => (x.label || x.textContent || '').trim() === 'Update');
      if (!b) return 'no Update button';
      b.click(); return 'pressed';""")
    shown = ""
    for _ in range(40):
        shown = chrome(m, "return window.gBrowser.selectedBrowser.currentURI.spec")
        if "/f/group/" in shown and "#update" not in shown:
            break
        time.sleep(0.25)
    check(who, "Update brings the notes forward, and the page takes the press",
          pressed == "pressed" and ("/f/group/" in shown or "/f/home" in shown) and "#update" not in shown, f"{pressed}; shown {shown}")
    # Later: away for that version.
    chrome(m, f"return window.formicariaUpdateShow({json.dumps(offer)}).then(() => true)")
    later = chrome(m, """
      const n = window.gNotificationBox.getNotificationWithValue('formicaria-update');
      if (!n) return 'no bar';
      const all = [...n.querySelectorAll('button'), ...(n.shadowRoot ? n.shadowRoot.querySelectorAll('button') : [])];
      const b = all.find(x => (x.label || x.textContent || '').trim() === 'Later');
      if (!b) return 'no Later button';
      b.click(); return 'pressed';""")
    time.sleep(1)
    chrome(m, f"return window.formicariaUpdateShow({json.dumps(offer)}).then(() => true)")
    again = chrome(m, probe)
    check(who, "Later puts it away for that version", later == "pressed" and not again, f"{later}; {again}")
    chrome(m, "Services.prefs.clearUserPref('formicaria.update.later'); return true")
    try:
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception:  # noqa: BLE001 - the connection goes with the browser
        pass
    for _ in range(60):
        if not bc.procs_under(ff):
            break
        time.sleep(0.5)
    bc.stop(ff)


def storage_cleanup(ff: Path, work: Path) -> None:
    """**Unused attachments, put aside and put back** (the owner, 2026-11-21: *"a broad clean up option
    in settings to allow the user to remove assets that nobody is using"*). A file whose only
    reference is its own attachment entry: found in Settings → Vaults & backup, ticked, removed from
    the vault's files, then put back."""
    who = "someone freeing the space of files no note uses"
    data = b"ID3\x04\x00\x00 a track nobody keeps" + bytes(4000)
    req = urllib.request.Request(f"{SERVER}/api/ingest?name=old-track.mp3&vault=", data=data, method="POST",
                                 headers={"Content-Type": "application/octet-stream"})
    asset = json.load(urllib.request.urlopen(req, timeout=30))
    h = asset["assets"][0].split(":", 1)[1]
    blob = work / "vault" / "blobs" / "sha256" / h[:2] / h[2:4] / h
    held = work / "vault" / ".fm-held" / h
    check(who, "set up: the file is in the vault", blob.exists(), str(blob))
    m = launch(ff, work / "profile-storage", f"{SERVER}/f/settings")
    try:
        time.sleep(6)
        content(m, """const n = document.querySelector('nav[aria-label="settings categories"]');
                      const b = n && [...n.querySelectorAll('button, a')].find((e) => e.textContent.trim() === 'Vaults & backup');
                      if (b) b.click(); return !!b;""")
        group = wait_for(m, "return !!document.querySelector('[aria-label^=\"unused attachments in \"]')", 20)
        check(who, "Vaults & backup has the unused attachments", bool(group))
        content(m, """const b = [...document.querySelectorAll('button')].find((e) => e.textContent.trim() === 'Look for attachments no note uses…');
                      if (b) b.click(); return !!b;""")
        row = wait_for(m, """const l = [...document.querySelectorAll('.storage-list label')].find((e) => e.textContent.includes('old-track.mp3'));
                             return l ? { ticked: l.querySelector('input').checked } : null;""", 20)
        check(who, "it is listed, kept only by its attachment entry, not ticked for the person",
              bool(row) and row.get("ticked") is False, str(row))
        content(m, """const l = [...document.querySelectorAll('.storage-list label')].find((e) => e.textContent.includes('old-track.mp3'));
                      l.querySelector('input').click();
                      setTimeout(() => [...document.querySelectorAll('button')].find((e) => e.textContent.trim().startsWith('Remove selected'))?.click(), 300);
                      return true;""")
        section = "(document.querySelector('[aria-label^=\"unused attachments in \"]') || {}).innerText || ''"
        said = wait_for(m, f"return /Put aside 1 file/.test({section})", 20)
        shown = content(m, "const g = document.querySelector('[aria-label^=\"unused attachments in \"]'); return g ? g.innerText.slice(0, 400) : 'no section: ' + location.href")
        check(who, "Remove selected puts it aside: out of the vault's files, held", bool(said) and not blob.exists() and held.exists(),
              f"said {said}; in blobs {blob.exists()}; held {held.exists()}; the section: {shown!r}")
        # Pressed once it is drawn (2026-11-29: a press sent before it was there missed, once in a run).
        wait_for(m, "return [...document.querySelectorAll('button')].some((e) => e.textContent.trim() === 'Put them back') || null", 20)
        content(m, """[...document.querySelectorAll('button')].find((e) => e.textContent.trim() === 'Put them back')?.click(); return true;""")
        back = wait_for(m, f"return /Put back 1 file/.test({section})", 20)
        check(who, "Put them back returns it", bool(back) and blob.exists() and not held.exists(),
              f"said {back}; in blobs {blob.exists()}")
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001 - the browser gone takes the connection with it
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)


READ_MEASURE_JS = r"""
const read = document.querySelector('.read');
const p = read && read.querySelector('p');
const pane = document.querySelector('article.panel');
if (!p || !pane) return null;
const probe = document.createElement('span');
probe.style.cssText = 'display:inline-block;width:1ch;visibility:hidden;position:absolute';
p.appendChild(probe);
const ch = probe.getBoundingClientRect().width;
probe.remove();
const pr = p.getBoundingClientRect();
const t = read.querySelector(':scope > table');
const tr = t ? t.getBoundingClientRect() : null;
return {
  chars: Math.round(pr.width / ch), text: Math.round(pr.width), pane: pane.clientWidth,
  table: tr ? Math.round(tr.width) : 0, tableMid: tr ? Math.round(tr.left + tr.width / 2) : 0,
  textMid: Math.round(pr.left + pr.width / 2), window: innerWidth,
};
"""


def reading_width(ff: Path, work: Path) -> None:
    """**Reading width** (the owner, 2026-11-21: a note on a laptop read *"super short in width"*).
    On a 1920 × 1080 window: the text runs about 75 characters by default; Settings → Look → Reading
    width, chosen in its own tab, changes the open note at once; ＋ → Full width widens one note; a
    wide table grows past the text, centred; the editor keeps the width the note reads at."""
    who = "someone reading on a wide laptop screen"
    words = " ".join(["The quick brown fox jumps over the lazy dog, then naps."] * 30)
    head = "| " + " | ".join(f"Column number {i}" for i in range(14)) + " |"
    rule = "|" + "---|" * 14
    row = "| " + " | ".join(f"value {i}" for i in range(14)) + " |"
    made = bc.post("/api/create_notes", {"notes": [{"title": "Wide reading", "body": f"{words}\n\n{head}\n{rule}\n{row}\n", "props": {}}]})
    nid = made[0]["id"]
    m = launch(ff, work / "profile-width", f"{SERVER}/f/note/{nid}")
    try:
        m.cmd("WebDriver:SetWindowRect", {"width": 1920, "height": 1080})
        time.sleep(6)
        got = wait_for(m, READ_MEASURE_JS, 20) or {}
        check(who, "by default a line holds about 75 characters (it was about 61)",
              70 <= (got.get("chars") or 0) <= 80, str(got))
        check(who, "a wide table grows past the text, up to the note, centred on the text",
              got.get("table", 0) > got.get("text", 0) + 50 and got.get("table", 0) <= got.get("pane", 0)
              and abs(got.get("tableMid", 0) - got.get("textMid", 0)) <= 2, str(got))
        def val(r):  # Marionette answers some commands bare, some under "value"
            return r.get("value", r) if isinstance(r, dict) else r
        note_win = val(m.cmd("WebDriver:GetWindowHandle"))
        win = val(m.cmd("WebDriver:NewWindow", {"type": "tab"}))
        m.cmd("WebDriver:SwitchToWindow", {"handle": win["handle"] if isinstance(win, dict) else win})
        m.cmd("WebDriver:Navigate", {"url": f"{SERVER}/f/settings"})
        picked = wait_for(m, """const l = document.querySelector('[aria-label="reading width"]');
                                const w = l && [...l.querySelectorAll('label')].find((x) => x.querySelector('.k')?.textContent.trim() === 'Wide');
                                if (w) w.querySelector('input').click(); return !!w;""", 25)
        check(who, "Settings → Look has Reading width", bool(picked))
        m.cmd("WebDriver:SwitchToWindow", {"handle": note_win})
        wide = wait_for(m, f"const r = (() => {{ {READ_MEASURE_JS} }})(); return r && r.chars >= 90 ? r : null;", 10) or {}
        check(who, "Wide, chosen in the Settings tab, reaches the open note at once: about 100 characters",
              92 <= (wide.get("chars") or 0) <= 108, str(wide))
        content(m, "document.querySelector('button[aria-label=\"note options\"]').click(); return true;")
        content(m, """const b = [...document.querySelectorAll('button.opt')].find((x) => x.textContent.trim() === 'Full width');
                      if (b) b.click(); return !!b;""", 600)
        full = wait_for(m, f"const r = (() => {{ {READ_MEASURE_JS} }})(); return r && r.text >= r.pane - 80 ? r : null;", 10) or {}
        check(who, "＋ → Full width gives this note the whole width", bool(full), str(full))
        content(m, "document.querySelector('button[aria-label=\"note options\"]').click(); return true;")
        content(m, """const b = [...document.querySelectorAll('button.opt')].find((x) => x.textContent.trim() === 'Readable width');
                      if (b) b.click(); return !!b;""", 600)
        back = wait_for(m, f"const r = (() => {{ {READ_MEASURE_JS} }})(); return r && r.chars <= 108 ? r : null;", 10) or {}
        check(who, "Readable width puts it back to the setting", 92 <= (back.get("chars") or 0) <= 108, str(back))
        reading = back.get("text", 0)
        content(m, "document.querySelector('.read p').click(); return true;", 300)
        ed = wait_for(m, """const c = document.querySelector('.cm-content');
                            if (!c) return null; const s = getComputedStyle(c);
                            return c.getBoundingClientRect().width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);""", 10)
        check(who, "being written, the text keeps the width it reads at", bool(ed) and abs(ed - reading) <= 24,
              f"editor {ed} vs reading {reading}")
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001 - the browser gone takes the connection with it
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)


def tone(seconds: int, hz: int) -> bytes:
    """A plain WAV of a tone, `seconds` long: a song every browser plays, made here, no download."""
    import io
    import math
    import struct
    import wave
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(8000)
        w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * hz * i / 8000)))
                               for i in range(8000 * seconds)))
    return buf.getvalue()


def music_player(ff: Path, work: Path) -> None:
    """**The music player, every button, and songs one after another** (the owner, 2026-11-21). Three
    20-second tones as songs in a playlist; Play pressed as a mouse presses it; then `ci/music-tour.js`
    goes through the deck as a person does and says what each button did."""
    who = "someone listening to a playlist"
    ids = []
    for name, hz in [("Tone A", 330), ("Tone B", 440), ("Tone C", 550)]:
        req = urllib.request.Request(f"{SERVER}/api/ingest?name={name.replace(' ', '-').lower()}.wav&vault=",
                                     data=tone(20, hz), method="POST",
                                     headers={"Content-Type": "application/octet-stream"})
        ref = json.load(urllib.request.urlopen(req, timeout=30))["assets"][0]
        made = bc.post("/api/create_notes", {"notes": [{"title": name, "props": {"log": "music", "audio": ref, "duration_s": 20}}]})
        ids.append(made[0]["id"])
    body = "".join(f"{i + 1}. [{t}](note:{n})\n" for i, (t, n) in enumerate(zip(["Tone A", "Tone B", "Tone C"], ids)))
    bc.post("/api/create_notes", {"notes": [{"title": "Three tones", "tags": ["playlist"], "body": body, "props": {}}]})
    m = launch(ff, work / "profile-music", f"{SERVER}/f/group/Music")
    try:
        time.sleep(6)
        content(m, """const t = [...document.querySelectorAll('[role=tab]')].find((b) => b.textContent.trim() === 'Playlists');
                      if (t) t.click(); return !!t;""")
        opened = wait_for(m, """const b = document.querySelector('button[aria-label="playlist Three tones"]');
                                if (b) b.click(); return !!b;""", 20)
        check(who, "the playlist is in Music", bool(opened))
        time.sleep(2)
        el = m.cmd("WebDriver:FindElement", {"using": "xpath", "value": "//button[normalize-space()='Play']"})["value"]
        m.cmd("WebDriver:ElementClick", {"id": next(iter(el.values()))})
        m.cmd("WebDriver:SetTimeouts", {"script": 600000})
        m.s.settimeout(660)  # the tour takes minutes; the connection's own 30 s would give up first
        tour = (ROOT / "ci" / "music-tour.js").read_text()
        r = m.cmd("WebDriver:ExecuteScript", {"args": [["Tone A", "Tone B", "Tone C"]],
                                              "script": f"return ({tour})(arguments[0]);"})
        got = r["value"] if isinstance(r, dict) else r
        m.s.settimeout(30)
        for name, st in (got or {}).get("steps", {}).items():
            check(who, name, st.get("ok"), st.get("said", ""))
        if not (got or {}).get("steps"):
            check(who, "the player could be gone through", False, str(got)[:300])
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001 - the browser gone takes the connection with it
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)


PRIVACY_PORT = 8794


def privacy_minded(ff: Path, work: Path) -> None:
    """**Someone who counts on the protections** (`privacy-plan-2026-11-19.md` 1.2): the privacy test
    site (`ci/privacy_site.py`) opened in formicaria's browser as it comes, and what each protection
    actually did there read back: trackers refused, the page's own script run, the "do not sell"
    signal sent, tracking parts taken off a link to another site, the strict mode's fingerprinting and
    bounce-tracking protection on, lookups encrypted to the chosen resolver, and *More sites* bringing
    no extension."""
    who = "someone who counts on the protections"
    site = subprocess.Popen([sys.executable, str(ROOT / "ci" / "privacy_site.py"), str(PRIVACY_PORT)],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    page = f"http://127.0.0.1:{PRIVACY_PORT}/page.html?other=http://localhost:{PRIVACY_PORT}"
    try:
        m = launch(ff, work / "profile-privacy", f"{SERVER}/f/group/Library")
        applied = None
        for _ in range(40):
            applied = chrome(m, "return Services.prefs.getIntPref('formicaria.privacy.v', -1)")
            if applied is not None and applied >= 0:
                break
            time.sleep(0.5)
        check(who, "the privacy switches reach the browser", applied is not None and applied >= 0, f"v={applied}")
        # **Whoever refuses them, and once the lists are there** (2026-11-19). A new profile reads its
        # tracker lists from Mozilla's list service after its first start, and with uBlock Origin Lite
        # downloading at the same first start a fixed 10 s sometimes read the page before them (nothing
        # refused; Firefox's "last update" preference proved no better a signal). So the page is opened
        # until the trackers are refused, for up to a minute. A tracker counts as refused when Firefox
        # recorded it refused or stood in for (its blocking log), or when the page asked for it and no
        # answer from its server came back (Lite, which answers before Firefox's protection sees it).
        chrome(m, """
          const net = window.__fmNet = {asked: [], answered: []};
          const host = (s) => { try { return s.QueryInterface(Ci.nsIChannel).URI.host; } catch (e) { return ''; } };
          const obs = window.__fmNetObs = { observe(s, t) {
            (t === 'http-on-opening-request' ? net.asked : net.answered).push(host(s)); } };
          for (const t of ['http-on-opening-request', 'http-on-examine-response',
                           'http-on-examine-cached-response', 'http-on-examine-merged-response'])
            Services.obs.addObserver(obs, t);
          return true;""")

        def blocking_log() -> set:
            m.cmd("Marionette:SetContext", {"value": "chrome"})
            try:
                log = m.cmd("WebDriver:ExecuteAsyncScript", {"args": [], "script": """
                  const done = arguments[arguments.length - 1];
                  Promise.resolve(gBrowser.selectedBrowser.getContentBlockingLog()).then(done, (e) => done(String(e)));"""})["value"]
            finally:
                m.cmd("Marionette:SetContext", {"value": "content"})
            try:
                entries = json.loads(log) if isinstance(log, str) else {}
            except ValueError:
                entries = {}
            # STATE_BLOCKED_TRACKING_CONTENT 0x1000, …SOCIALTRACKING 0x10000, …FINGERPRINTING 0x40,
            # STATE_REPLACED_TRACKING_CONTENT (a stand-in) 0x10, STATE_ALLOWED_TRACKING_CONTENT… not counted.
            return {o for o, rows in entries.items() for r in rows if r and r[1] and (r[0] & (0x1000 | 0x10000 | 0x40 | 0x10))}

        # **The lists first, then the trackers** (2026-12-18). They came from Mozilla 17 to 72 s after a new
        # profile's first start, and a page opened before them is not protected: a slow list read as a
        # broken protection. Waited for by looking, and said apart when they never come.
        began, lists = time.time(), 0
        while time.time() - began < 240:
            lists = chrome(m, """
              const d = Cc['@mozilla.org/url-classifier/dbservice;1'].getService(Ci.nsIUrlClassifierDBService);
              return new Promise((done) => {
                d.getTables((t) => done(t.split('\\n').filter((x) => /^(social|analytics|ads|content)-track-digest256;./.test(x)).length));
                setTimeout(() => done(0), 4000); });""") or 0
            if lists >= 4:
                break
            time.sleep(1)
        print(f"usability:      tracker lists: {lists} of 4 after {time.time() - began:.0f} s")
        check(who, "Mozilla's tracker lists reach a new browser", lists >= 4, f"{lists} of 4 in {time.time() - began:.0f} s")
        for attempt in range(1, 7):
            chrome(m, "window.__fmNet.asked.length = 0; window.__fmNet.answered.length = 0; return true;")
            goto(m, page, 6)
            net = chrome(m, "return window.__fmNet") or {}
            refused = blocking_log()

            def kept_out(part: str) -> bool:
                asked = any(part in h for h in net.get("asked", []))
                answered = any(part in h for h in net.get("answered", []))
                return any(part in o for o in refused) or (asked and not answered)
            ga, fb = kept_out("google-analytics.com"), kept_out("facebook.net")
            if ga and fb:
                break
            time.sleep(4)
        exts = chrome(m, "return JSON.parse(Services.prefs.getStringPref('formicaria.privacy.addons', '[]'))")
        fm = content(m, "return window.fm || null") or {}
        check(who, "the page's own script runs", fm.get("app") == 1, json.dumps(fm)[:300])
        trackers = lambda xs: sorted(h for h in set(xs) if "google" in h or "facebook" in h)
        print(f"usability:      trackers, opening {attempt}: Firefox refused {sorted(refused)}; asked "
              f"{trackers(net.get('asked', []))}, answered {trackers(net.get('answered', []))}; extensions {exts}")
        check(who, "trackers are refused (Facebook's pixel; Google Analytics stood in for)", ga and fb,
              f"after {attempt} openings: Firefox refused {sorted(refused)}; answered "
              f"{trackers(net.get('answered', []))}; extensions {exts}; "
              f"page {json.dumps({k: fm.get(k) for k in ('ga', 'fb')})}")
        check(who, "sites are told not to sell or share (Sec-GPC: 1)",
              (fm.get("headers") or {}).get("sec-gpc") == "1", json.dumps(fm.get("headers"))[:300])
        content(m, "document.getElementById('tracked').click(); return true;")
        time.sleep(4)
        landed = content(m, "return location.href") or ""
        check(who, "a link to another site loses its tracking parts", "landing.html" in landed and "id=7" in landed
              and not any(t in landed for t in ("fbclid", "utm_source", "gclid")), landed)
        prefs = chrome(m, """return {
          category: Services.prefs.getStringPref('browser.contentblocking.category', ''),
          strict: Services.prefs.getStringPref('browser.contentblocking.features.strict', ''),
          trr: Services.prefs.getIntPref('network.trr.mode', 0),
          uri: Services.prefs.getStringPref('network.trr.uri', ''),
          strip: Services.prefs.getStringPref('privacy.query_stripping.strip_list', '').split(' ').length,
        }""") or {}
        feats = set(str(prefs.get("strict", "")).split(","))
        check(who, "strict protection, with fingerprinting and bounce-tracking protection",
              prefs.get("category") == "strict" and {"fpp", "btp", "qps", "fp"} <= feats, json.dumps(prefs)[:300])
        check(who, "lookups go encrypted to Quad9 (the system's only as fallback)",
              prefs.get("trr") == 2 and "quad9" in str(prefs.get("uri")), json.dumps(prefs)[:300])
        check(who, "Firefox strips the wider list of tracking parts", (prefs.get("strip") or 0) > 200, json.dumps(prefs)[:300])
        bc.post("/api/set_privacy", {"more_sites": True})
        time.sleep(12)
        addons = chrome(m, "return Services.prefs.getStringPref('formicaria.privacy.addons', '[]')") or "[]"
        check(who, "More sites brings no extension", "gdpr@cavi.au.dk" not in addons and "74145f27" not in addons, addons)
        bc.post("/api/set_privacy", {"more_sites": False})
        # 🔥 says what stays signed in as it is at the press, not as it was read last.
        asked = """const p = document.getElementById('formicaria-fire-panel'); return p?.state === 'open' ? document.getElementById('formicaria-fire-said').textContent : '';"""
        bc.post("/api/set_privacy", {"fireproof_add": "kept-just-now.example"})
        chrome(m, "document.getElementById('formicaria-fire').click(); return 1;")
        said = ""
        for _ in range(20):
            said = chrome(m, asked) or ""
            if said:
                break
            time.sleep(0.25)
        check(who, "🔥's question names a site kept signed in a moment ago", "kept-just-now.example" in said, said)
        chrome(m, "document.getElementById('formicaria-fire-panel')?.hidePopup(); return 1;")
        # The window the browser started in closes, another stays: the switches still reach it.
        old = m.cmd("WebDriver:GetWindowHandle")["value"]
        chrome(m, "window.OpenBrowserWindow(); return 1;")
        others = []
        for _ in range(60):
            hs = m.cmd("WebDriver:GetWindowHandles")
            others = [h for h in (hs["value"] if isinstance(hs, dict) else hs)]
            if chrome(m, "return [...Services.wm.getEnumerator('navigator:browser')].length") == 2 and len(others) > 1:
                break
            time.sleep(0.25)
        time.sleep(2)
        fresh = next((h for h in others if h != old and not m.cmd("WebDriver:SwitchToWindow", {"handle": h}) is False
                      and chrome(m, "return window !== [...Services.wm.getEnumerator('navigator:browser')][0]")), None)
        check(who, "set up: a second window", fresh is not None, str(others))
        if fresh:
            chrome(m, "for (const w of [...Services.wm.getEnumerator('navigator:browser')]) if (w !== window) w.close(); return 1;")
            v = bc.post("/api/set_privacy", {"fireproof_add": "kept-later.example", "more_sites": True}).get("v")
            seen = None
            for _ in range(60):
                seen = chrome(m, "return Services.prefs.getIntPref('formicaria.privacy.v', -1)")
                if seen == v:
                    break
                time.sleep(0.25)
            check(who, "a switch changed after the first window closed reaches the browser", v is not None and seen == v, f"v {v}, browser {seen}")
            bc.post("/api/set_privacy", {"more_sites": False})
        try:
            m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
        except Exception:  # noqa: BLE001 - the connection goes with the browser
            pass
        bc.stop(ff)
    finally:
        site.terminate()


def settings_alone(ff: Path, work: Path) -> None:
    """**Settings, the only tab, clicked around** (2026-11-19; the owner: *"the update lines were out
    but not clickable, as I tried to click on a random place it crashed"*). formicaria's Settings page
    opened on its own (one tab, one entry in its history, as a start restores it); a click beside the
    panel, a click where the update notice is, then its ✕: the browser still open after each, and
    leaving Settings lands on the notes."""
    who = "someone on the Settings page alone"
    m = launch(ff, work / "profile-settings", f"{SERVER}/f/settings")
    time.sleep(6)
    alive = lambda: chrome(m, "return gBrowser.tabs.length")  # noqa: E731 - raises once the browser has gone

    def click_at(x: int, y: int) -> None:
        m.cmd("WebDriver:PerformActions", {"actions": [{
            "type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"},
            "actions": [{"type": "pointerMove", "x": x, "y": y, "origin": "viewport"},
                        {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
        m.cmd("WebDriver:ReleaseActions", {})
        time.sleep(2)

    try:
        # One tab, Settings: any other the start opened is closed first — the notes too, which the
        # start now opens beside a Settings that came back alone (`left_on_settings`, 2026-11-21).
        chrome(m, """const keep = [...gBrowser.tabs].find((t) => t.linkedBrowser.currentURI.spec.includes('/f/settings'))
                       || gBrowser.selectedTab;
                     gBrowser.selectedTab = keep;
                     for (const t of [...gBrowser.tabs]) if (t !== keep) gBrowser.removeTab(t);
                     return true;""")
        shown = wait_for(m, "return !!document.querySelector('[role=dialog], .panel')", 20)
        check(who, "Settings shows on its own page", bool(shown))
        check(who, "nothing covers the page to close Settings on a click",
              content(m, "return document.querySelector('.settings-backdrop') === null") is True)
        click_at(1300, 700)  # beside the panel, on the page (the rail is down the left since the shell)
        click_at(200, 12)   # the top line, where the update notice is
        still = alive()
        check(who, "a click beside Settings leaves the browser open", bool(still), f"tabs {still}")
        # Leaving Settings: the rail's Home (the shell's Settings is a place, with no ✕ of its own).
        content(m, """[...document.querySelectorAll('nav[aria-label="formicaria"] button')].find((x) => x.textContent.includes('Home'))?.click(); return true;""")
        time.sleep(3)
        still = alive()
        landed = content(m, "return location.pathname") or ""
        check(who, "leaving Settings goes to the notes, the browser still open",
              bool(still) and landed.startswith("/f/home"), f"tabs {still}, at {landed}")
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001 - the browser gone takes the connection with it
        # Said, and nothing more asked of a connection whose browser has gone (asking hung).
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)


def diary_kept(work: Path) -> None:
    """**The usage diary kept this run** (`fm_app::diary`, 2026-11-20): the server's start, commands
    counted by name, a sample of each part's memory, the browser's start and the pages opened — and
    no web address and no note's title or text, though this run opened sites and wrote notes."""
    who = "the usage diary"
    time.sleep(16)  # one more turn of the sampler
    lines = []
    for f in sorted((work / "config" / "formicaria" / "diary").glob("*.jsonl")):
        for l in f.read_text().splitlines():
            try:
                lines.append(json.loads(l))
            except ValueError:
                pass
    kinds = {v.get("kind") for v in lines}
    check(who, "this start is in it", "start" in kinds, str(sorted(kinds, key=str)))
    used = {c for v in lines if v.get("kind") == "use" for c in v.get("commands", {})}
    check(who, "commands are counted by name", len(used) >= 3, str(sorted(used))[:300])
    parts = {p for v in lines if v.get("kind") == "sample" for p in v.get("parts", {})}
    check(who, "each part's memory is sampled", {"server", "browser"} <= parts, str(sorted(parts)))
    whats = {v.get("what") for v in lines if v.get("kind") == "browser"}
    check(who, "formicaria's browser says its start", "started" in whats, str(sorted(whats, key=str)))
    pages = {v.get("page") for v in lines if v.get("kind") == "page"}
    check(who, "pages opened are named by their kind", bool(pages), str(sorted(pages, key=str)))
    text = "\n".join(json.dumps(v) for v in lines)
    leaks = [w for w in ("://", "wikipedia", "youtube", "Check Reader", "reader@example.org") if w in text]
    check(who, "no address, name or note in it", not leaks, str(leaks))


def look(ff: Path, work: Path) -> None:
    """**What a person sees, as pictures** (the owner, 2026-11-19: *"see it yourself"*): formicaria's
    browser on a video page, the whole window drawn to `work/look-*.png`, and where formicaria's own
    buttons are, measured. Run on its own: `FM_USABILITY_ONLY=look`."""
    who = "what a person sees"
    m = launch(ff, work / "profile-look", "https://www.youtube.com/watch?v=Cr8K88UcO0s", 'user_pref("browser.window.width", 1400);\nuser_pref("browser.window.height", 900);\n')
    time.sleep(10)
    m.cmd("Marionette:SetContext", {"value": "chrome"})
    try:
        # The video's tab in front, as the person had it (formicaria opens its notes beside it).
        m.cmd("WebDriver:ExecuteScript", {"args": [], "script": """
          const t = gBrowser.tabs.find((t) => /youtube/.test(t.linkedBrowser.currentURI.spec));
          if (t) gBrowser.selectedTab = t;"""})
        time.sleep(2)
        icons = m.cmd("WebDriver:ExecuteScript", {"args": [], "script": """
          const ant = document.getElementById('browser_formicaria-org_github_io-browser-action');
          const page = document.getElementById('pageAction-urlbar-browser_formicaria-org_github_io');
          const img = (e) => e && (getComputedStyle(e).listStyleImage + ' ' + (e.querySelector('image, .urlbar-icon, .toolbarbutton-icon')?.getAttribute('src') ?? ''));
          return { ant: img(ant), page: img(page) };"""})["value"]
        print(f"usability: [{who}] icons: {json.dumps(icons)[:400]}")
        where = m.cmd("WebDriver:ExecuteScript", {"args": [], "script": """
          const out = {};
          for (const id of ['browser_formicaria-org_github_io-browser-action', 'formicaria-settings', 'formicaria-home', 'pageActionButton']) {
            const e = document.getElementById(id);
            const r = e?.getBoundingClientRect();
            out[id] = e ? { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y),
              hidden: e.hidden, display: getComputedStyle(e).display, parent: e.parentElement?.id } : null;
          }
          out.urlbarButtons = [...document.querySelectorAll('#page-action-buttons > *, .urlbar-page-action')].map((e) => e.id).filter(Boolean);
          out.tabsToolbar = [...(document.getElementById('TabsToolbar-customization-target')?.children ?? [])].map((e) => e.id);
          return out;"""})["value"]
        print(f"usability: [{who}] buttons: {json.dumps(where)}")
        shot = m.cmd("WebDriver:TakeScreenshot", {"full": False, "hash": False})["value"]
        (work / "look-window.png").write_bytes(base64.b64decode(shot))
    finally:
        m.cmd("Marionette:SetContext", {"value": "content"})
    ant = (where or {}).get("browser_formicaria-org_github_io-browser-action") or {}
    check(who, "the ant is drawn in the window", bool(ant) and ant.get("w", 0) > 0 and ant.get("h", 0) > 0, json.dumps(ant))
    try:
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception:  # noqa: BLE001
        pass
    bc.stop(ff)


VISIBLE_JS = r"""
const seen = (e) => { const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
  return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && r.bottom > 0 && r.top < innerHeight; };
const name = (e) => (e.getAttribute('aria-label') || e.textContent || e.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
return {
  url: location.pathname, title: document.title,
  controls: [...document.querySelectorAll('button, a[href], [role=tab], [role=menuitem], input, select')]
    .filter(seen).map((e) => `${e.tagName.toLowerCase()}${e.getAttribute('role') ? '[' + e.getAttribute('role') + ']' : ''}: ${name(e)}${e.title && e.title !== name(e) ? ' (title: ' + e.title + ')' : ''}`),
  headings: [...document.querySelectorAll('h1, h2, h3')].filter(seen).map(name),
};
"""


def first_hour_pictures(ff: Path, work: Path) -> None:
    """**The first hour, as pictures** (the owner, 2026-11-22: *"do the audit first"*): formicaria's
    browser at 1440 × 900 on the screens a new person meets, each drawn to `work/audit-*.png` with the
    controls a person can see listed in `work/audit-*.json`. Run on its own: `FM_USABILITY_ONLY=audit`.
    Invented notes only."""
    who = "the first hour, pictures"
    bc.post("/api/create_notes", {"notes": [
        {"title": "Reading list", "tags": ["reading"], "body": "- The ant colony as a superorganism\n- Trails and pheromones\n", "props": {}},
        {"title": "Field notes, week 3", "body": "## Tuesday\n\nThe colony moved two metres east. **Why?** See [[Reading list]].\n", "props": {}},
        {"title": "Write the methods section", "body": "", "props": {"due": "2026-11-28", "status": "todo"}},
        {"title": "Order the new nest", "body": "", "props": {"due": "2026-11-25", "status": "doing"}},
    ]})
    made = bc.post("/api/create_notes", {"notes": [{"title": "Meeting with the lab", "body": "Agenda:\n\n1. Results\n2. Next steps\n", "props": {}}]})
    nid = made[0]["id"]
    m = launch(ff, work / "profile-audit", f"{SERVER}/f/group/Library",
               'user_pref("browser.window.width", 1440);\nuser_pref("browser.window.height", 900);\n')
    def shot(name: str) -> None:
        time.sleep(2)
        try:
            (work / f"audit-{name}.json").write_text(json.dumps(content(m, VISIBLE_JS), indent=1))
        except Exception as e:  # noqa: BLE001
            (work / f"audit-{name}.json").write_text(json.dumps({"error": repr(e)}))
        m.cmd("Marionette:SetContext", {"value": "chrome"})
        try:
            png = m.cmd("WebDriver:TakeScreenshot", {"full": False, "hash": False})["value"]
            (work / f"audit-{name}.png").write_bytes(base64.b64decode(png))
        finally:
            m.cmd("Marionette:SetContext", {"value": "content"})
    def key(*keys: str) -> None:
        down = [{"type": "keyDown", "value": k} for k in keys]
        up = [{"type": "keyUp", "value": k} for k in reversed(keys)]
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions": down + up}]})
        m.cmd("WebDriver:ReleaseActions")
    try:
        m.cmd("WebDriver:SetWindowRect", {"width": 1440, "height": 900})
        time.sleep(8)
        shot("01-home")
        (work / "audit-preview.json").write_text(json.dumps(content(m, """
          return [...document.querySelectorAll('.post .preview, .preview')].slice(0, 4).map((p) => {
            const st = getComputedStyle(p); const r = p.getBoundingClientRect();
            return { text: p.textContent.slice(0, 120), h: Math.round(r.height), top: Math.round(r.top),
              display: st.display, maxH: st.maxHeight, overflow: st.overflow, color: st.color, mask: st.maskImage,
              ws: st.whiteSpace, lh: st.lineHeight, fs: st.fontSize, scrollH: p.scrollHeight, scrollTop: p.scrollTop,
              cls: p.className, parent: getComputedStyle(p.parentElement).display + ' ' + getComputedStyle(p.parentElement).flexDirection };
          });"""), indent=1))
        (work / "audit-preview-top.json").write_text(json.dumps(content(m, """
          const p = document.querySelector('.post .preview'); if (!p) return null;
          const r = p.getBoundingClientRect();
          const at = (y) => { const e = document.elementFromPoint(r.left + 15, y); return e ? e.tagName + '.' + e.className + ' ' + (e.textContent || '').slice(0, 30) : null; };
          return { line1: at(r.top + 6), line2: at(r.top + 25), line3: at(r.bottom - 6), rect: [r.left, r.top, r.width, r.height] };""")))
        content(m, "const s = document.createElement('style'); s.textContent = '.post .preview { mask-image: none !important; }'; document.head.appendChild(s); return true;")
        shot("01b-no-mask")
        # Home (2026-11-23): wide, the Journal page, and narrow as a phone-width window has it.
        goto(m, f"{SERVER}/f/home", 6); shot("01c-home")
        # Home arranged: a heatmap across, the board full width, the journal narrow; and in dark mode.
        homes = bc.post("/api/tagged", {"tag": "home", "limit": 1}) or []
        arranged = ("![](card:stat:notes?size=glance&phone=1&w=half&h=short)\n"
                    "![](card:journal?size=summary&phone=1&w=narrow&h=tall)\n"
                    "![](card:heat:notes?size=full&phone=0&w=wide&h=medium)\n"
                    "![](card:board:tasks?size=full&phone=0&w=full&h=medium)\n"
                    "![](card:due?size=summary&phone=1&w=half&h=short)\n")
        if homes:
            got = bc.post("/api/get", {"id": homes[0]["id"]}) or {}
            bc.post("/api/update_body", {"id": homes[0]["id"], "body": arranged, "base": got.get("version", "")})
        else:
            bc.post("/api/create_notes", {"notes": [{"title": "Home", "body": arranged, "tags": ["home"], "props": {}}]})
        goto(m, f"{SERVER}/f/home", 6); shot("01f-home-arranged")
        content(m, "document.documentElement.dataset.theme = 'dark'; return true;", 800); shot("01g-home-dark")
        content(m, "document.documentElement.dataset.theme = 'light'; return true;", 300)
        goto(m, f"{SERVER}/f/today", 5); shot("01d-journal")
        # The rail folded away (2026-11-24), and back for what follows.
        content(m, "document.querySelector('button[aria-label=\"hide the side panel\"]').click(); return true;", 800)
        shot("01h-rail-folded")
        content(m, "document.querySelector('button[aria-label=\"show the side panel\"]').click(); return true;", 500)
        m.cmd("WebDriver:SetWindowRect", {"width": 520, "height": 900})
        goto(m, f"{SERVER}/f/home", 6); shot("01e-home-narrow")
        m.cmd("WebDriver:SetWindowRect", {"width": 1440, "height": 900})
        goto(m, f"{SERVER}/f/new", 4); shot("02-new-tab")
        goto(m, f"{SERVER}/f/note/{nid}", 5); shot("03-note")
        content(m, "document.querySelector('button[aria-label=\"note options\"]')?.click(); return true;")
        shot("04-note-options")
        key("\ue00c")  # Escape
        content(m, "document.querySelector('.read p, .read li')?.click(); return true;")
        shot("05-note-editing")
        key("\ue00c")
        goto(m, f"{SERVER}/f/group/Library", 5)
        key("\ue009", "k"); shot("06-ctrl-k")  # Control+K
        key("\ue00c")
        key("/"); shot("07-slash-search")
        key("\ue00c")
        for path, name in [("/f/group/Notes", "08-notes"), ("/f/group/Tasks", "09-tasks"), ("/f/agenda", "10-agenda"),
                           ("/f/settings", "11-settings"), ("/f/privacy", "12-privacy")]:
            goto(m, f"{SERVER}{path}", 5)
            shot(name)
        check(who, "the pictures were drawn", (work / "audit-01-home.png").exists())
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)


AUDIT_JS = r"""
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const seen = (e) => { if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
const byText = (re, sel = 'button, a, [role=menuitem], [role=tab], summary') =>
  [...document.querySelectorAll(sel)].filter(seen).find((e) => re.test((e.textContent || e.getAttribute('aria-label') || '').trim()));
const until = async (f, secs = 6) => { for (let i = 0; i < secs * 4; i++) { let v = null; try { v = f(); } catch {} if (v) return v; await sleep(250); } return null; };
const task = arguments[0];
const out = { task, ok: false, clicks: 0, said: '' };
const click = async (e) => { if (!e) return false; e.click(); out.clicks++; await sleep(700); return true; };
const key = (k, o = {}) => (document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...o }));
try {
  if (task === 'search-visible') {
    const f = [...document.querySelectorAll('input')].filter(seen).find((i) => i.type === 'search' || /search|find/i.test(i.placeholder + (i.getAttribute('aria-label') || '')));
    out.ok = !!f; out.said = f ? (f.placeholder || f.getAttribute('aria-label')) : 'no search field on the screen';
  } else if (task === 'own-view') {
    const b = byText(/new view|add view|create view|\+ view|new board|new table/i);
    out.ok = !!b; out.said = b ? b.textContent.trim() : 'no control to make a view';
  } else if (task === 'history') {
    await click(document.querySelector('button[aria-label="note options"]'));
    const b = byText(/history|versions?|earlier/i, 'button.opt');
    out.ok = !!b; out.said = b ? b.textContent.trim() : 'note options: ' + [...document.querySelectorAll('button.opt')].map((e) => e.textContent.trim()).join(', ');
    document.querySelector('button[aria-label="close options"]')?.click();
  } else if (task === 'link-suggest') {
    document.querySelector('.read p, .read li')?.click(); out.clicks++;
    const ed = await until(() => document.querySelector('.cm-content'));
    if (!ed) { out.said = 'no editor'; return out; }
    ed.focus();
    document.execCommand('insertText', false, ' [[Rea');
    const pop = await until(() => [...document.querySelectorAll('[role=listbox], .slash-menu')].find(seen), 3);
    out.ok = !!pop; out.said = pop ? pop.textContent.trim().slice(0, 80) : 'typing [[ offers nothing';
  } else if (task === 'delete-undo') {
    await click(document.querySelector('button[aria-label="note options"]'));
    await click(byText(/^Delete$/, 'button.opt'));
    await click(byText(/^(Delete|Yes, delete|Delete it)$/));
    const toast = await until(() => [...document.querySelectorAll('[role=status], [role=alert], .toast')].find((e) => /undo/i.test(e.textContent)), 4);
    out.ok = !!toast; out.said = toast ? toast.textContent.trim().slice(0, 80) : 'after delete: ' + location.pathname + ' — no Undo offered';
  }
} catch (e) { out.said = 'error: ' + e; }
return out;
"""


def backs_up_by_itself(ff: Path, work: Path) -> None:
    """**The computer backs up by itself** (found 2026-11-22: the loop ran only in the older frame,
    so formicaria's browser never sent notes by itself). A vault with a remote (a bare repository
    here), sent once by hand, as a first backup always is; a note changed while a formicaria page is
    open; within a few minutes, without a press, the change is in the remote."""
    who = "someone whose notes back up by themselves"
    remote = work / "remote.git"
    if remote.exists():
        shutil.rmtree(remote)
    subprocess.run(["git", "init", "-q", "--bare", str(remote)], check=True)
    bc.post("/api/set_git_remote", {"url": remote.as_uri(), "name": "Check Reader",
                                     "email": "reader@example.org", "vault": ""})
    made = bc.post("/api/create_notes", {"notes": [{"title": "Sent by itself", "body": "First.\n", "props": {}}]})
    nid = made[0]["id"]
    bc.post("/api/commit", {"message": "first backup", "vault": ""})
    bc.post("/api/push", {"message": "first backup", "vault": ""})
    def remote_log() -> str:
        r = subprocess.run(["git", "--git-dir", str(remote), "log", "--all", "-p", "-n", "5"],
                           capture_output=True, text=True)
        return r.stdout
    check(who, "set up: the first backup is in the remote", "First." in remote_log())
    m = launch(ff, work / "profile-backup", f"{SERVER}/f/group/Library")
    try:
        time.sleep(6)
        bc.post("/api/update_body", {"id": nid, "body": "First.\nChanged on the computer.\n", "base": ""})
        bc.post("/api/commit", {"message": "auto: edit", "vault": ""})
        arrived = False
        for _ in range(60):  # five minutes at most: a tick, the quiet wait, the push
            time.sleep(5)
            if "Changed on the computer." in remote_log():
                arrived = True
                break
        check(who, "a change made on the computer reaches the remote without a press", arrived,
              remote_log()[-400:])
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)


def the_shell(ff: Path, work: Path) -> None:
    """**The shell and Home** (P2b; Home, 2026-11-23): one frame on every page of formicaria's browser.
    Home opens on today's journal entry, ready to write in, and the entry is made by typing; the rail
    moves between places in the tab (no reload); a note opens beside the page; *Pin to Home* puts a
    section on Home; Edit Home's changes survive a reload (Home is a note tagged `home`); the Journal
    page holds only the journal; the rail folds away and back; Settings is one gear; Web is a section, and the one box opens an address; ＋ New
    makes a board."""
    who = "someone finding their way around"
    bc.post("/api/create_notes", {"notes": [
        {"title": "Write the methods", "body": "", "props": {"status": "todo"}},
        {"title": "Lab diary", "body": "Today the colony moved.\n", "props": {}}]})
    m = launch(ff, work / "profile-shell", f"{SERVER}/f/home",
               'user_pref("browser.window.width", 1440);\nuser_pref("browser.window.height", 900);\n')

    def key(*keys: str) -> None:
        down = [{"type": "keyDown", "value": k} for k in keys]
        up = [{"type": "keyUp", "value": k} for k in reversed(keys)]
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions": down + up}]})
        m.cmd("WebDriver:ReleaseActions", {})

    def rail(label: str) -> None:
        content(m, f"""[...document.querySelectorAll('nav[aria-label="formicaria"] button')]
                       .find((x) => x.textContent.trim().replace(/^\\S\\s+/, '').startsWith({json.dumps(label)}))?.click();
                       return true;""")

    try:
        m.cmd("WebDriver:SetWindowRect", {"width": 1440, "height": 900})
        time.sleep(7)
        # Home: the day's entry, ready; no list of every section (the rail has them).
        ready = wait_for(m, "return !!document.querySelector('section[aria-label^=\"journal, \"] .cm-content')", 15)
        listed = content(m, "return !!document.querySelector('[aria-label=\"what you can do here\"]')")
        check(who, "Home opens on today's journal entry, ready to write in, and lists no sections", bool(ready) and not listed,
              f"entry {ready}; section list {listed}")
        content(m, "document.querySelector('section[aria-label^=\"journal, \"] .cm-content').focus(); return true;", 300)
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions":
              [a for ch in "Fed the colony" for a in ({"type": "keyDown", "value": ch}, {"type": "keyUp", "value": ch})]}]})
        m.cmd("WebDriver:ReleaseActions", {})
        time.sleep(3)
        days = bc.post("/api/journal", {"on_or_before": "9999-12-31", "limit": 1}) or []
        body = (bc.post("/api/get", {"id": days[0]["id"]}) or {}).get("body", "") if days else ""
        check(who, "typing in it makes today's entry, a note tagged journal", "Fed the colony" in body,
              f"{[d.get('title') for d in days]}: {body[:80]!r}")
        # The rail, in the tab: a marker set on the page survives the move (no reload).
        content(m, "window.__stayed = 1; return true;")
        rail("Tasks")
        moved = wait_for(m, "return location.pathname === '/f/group/Tasks' && window.__stayed === 1", 8)
        check(who, "the rail goes to Tasks in the same tab, without a reload", bool(moved),
              str(content(m, "return location.pathname + ' ' + window.__stayed")))
        back_and_forward(m, who)
        rail("Tasks")
        wait_for(m, "return location.pathname === '/f/group/Tasks' || null", 8)
        # A card opens beside the page.
        opened = wait_for(m, """const c = [...document.querySelectorAll('.card')].find((e) => e.textContent.includes('Write the methods'));
                                if (c) c.click(); return !!c;""", 10)
        beside = wait_for(m, "return !!document.querySelector('aside[aria-label=\"the note beside\"]')", 8)
        check(who, "a note opens beside the page", bool(opened) and bool(beside))
        # It closes, giving the page its width back; opened again, it takes the full screen.
        content(m, "document.querySelector('button[aria-label=\"close the note beside\"]').click(); return true;", 1200)
        # Polled: a page driven by the test runs its timers lazily while the test waits.
        gone = wait_for(m, "return !document.querySelector('aside[aria-label=\"the note beside\"]') || null", 4)
        check(who, "the note beside closes", gone is True, str(gone))
        wait_for(m, """const c = [...document.querySelectorAll('.card')].find((e) => e.textContent.includes('Write the methods'));
                       if (c) c.click(); return !!c;""", 10)
        wait_for(m, "return !!document.querySelector('aside[aria-label=\"the note beside\"]')", 8)
        content(m, "[...document.querySelectorAll('aside button')].find((b) => b.textContent.includes('Full screen')).click(); return true;", 2500)
        full = content(m, "return location.pathname")
        check(who, "the note beside takes the full screen", str(full).startswith("/f/note/"), str(full))
        goto(m, f"{SERVER}/f/group/Tasks", 5)
        # Pin to Home, from the section's bar.
        content(m, "[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Pin to Home')?.click(); return true;", 2500)
        # The Journal page holds the journal and nothing else (the owner, 2026-11-24).
        rail("Journal")
        held = wait_for(m, """const p = document.querySelector('.journal'); if (!p || !p.querySelector('section[aria-label^="journal, "]')) return null;
            return [...p.querySelectorAll('section[aria-label]')].map((r) => r.getAttribute('aria-label'));""", 8)
        check(who, "the Journal page holds the journal and nothing else",
              bool(held) and all(n == "earlier days" or n.startswith("journal, ") for n in held), str(held))
        # Home, arranged where it is: a card's ⋯ makes it the full width (it then takes the whole
        # row), and another card's ⋯ removes it; both stay after a reload (2026-11-23).
        rail("Home")
        wait_for(m, "return !!document.querySelector('button[aria-label=\"more for Due and planned\"]')", 10)
        content(m, "document.querySelector('button[aria-label=\"more for Due and planned\"]').click(); return true;", 500)
        content(m, "[...document.querySelectorAll('.cmenu button')].find((b) => b.textContent.trim() === 'Full width')?.click(); return true;", 2500)
        span = content(m, """const li = [...document.querySelectorAll('li.card')].find((e) => e.textContent.includes('Due and planned'));
                             const grid = li && li.parentElement;
                             return li && grid ? Math.round(li.getBoundingClientRect().width / grid.getBoundingClientRect().width * 100) : null;""")
        check(who, "a card's ⋯ → Full width makes it take the whole row", (span or 0) >= 97, f"{span}% of the grid")
        # Home draws again after the change just saved; its ⋯ come back with it.
        wait_for(m, "return !!document.querySelector('button[aria-label=\"more for Continue\"]') || null", 6)
        content(m, "document.querySelector('button[aria-label=\"more for Continue\"]').click(); return true;", 500)
        content(m, "[...document.querySelectorAll('.cmenu button')].find((b) => b.textContent.trim() === 'Remove from Home')?.click(); return true;", 2500)
        # A section hidden from the rail leaves it.
        content(m, "document.querySelector('button[aria-label=\"more for Health\"]').click(); return true;", 400)
        content(m, "[...document.querySelectorAll('[role=menuitem]')].find((b) => b.textContent.trim() === 'Hide from the rail')?.click(); return true;", 800)
        hidden = content(m, """const l = document.querySelector('nav[aria-label="formicaria"] ul[aria-label="sections"]');
                               return l ? !l.textContent.includes('Health') : null;""")
        check(who, "a section hidden from the rail leaves it", hidden is True, str(hidden))
        goto(m, f"{SERVER}/f/home", 6)
        shown = wait_for(m, "const l = document.querySelector('[aria-label=\"home cards shown\"]'); return l ? l.textContent : null", 10) or ""
        # A pinned section is a small card on the grid, among the others (2026-11-25).
        pinned = content(m, "return !!document.querySelector('li.card.tile-card[data-ref=\"section:tasks\"]')")
        check(who, "Home keeps its editing across a reload, with the section pinned to it",
              "Continue" not in shown and pinned is True, f"cards {shown[:160]!r}; pinned {pinned}")
        home_arranged(m, who)
        journal_pressed_low(m, who)
        # Web, a section; the one box opens an address.
        rail("Web")
        table = wait_for(m, "return location.pathname === '/f/group/Web' && !!document.querySelector('[aria-label=\"view as\"]')", 8)
        field = "document.querySelector('input[aria-label=\"search notes\"]')"
        content(m, f"const f = {field}; f.focus(); return true;", 300)
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions":
              [a for ch in "example.org" for a in ({"type": "keyDown", "value": ch}, {"type": "keyUp", "value": ch})]}]})
        m.cmd("WebDriver:ReleaseActions", {})
        offered = wait_for(m, "return [...document.querySelectorAll('button.web')].map((b) => b.textContent.trim()).join(' | ') || null", 6) or ""
        check(who, "Web is a section, and the one box offers to open an address", bool(table) and "Go to example.org" in offered,
              f"page {table}; offered {offered!r}")
        key("\ue00c")  # Escape: the box closes, nothing opened
        # **The layout guard, on a laptop and at a phone's width** (2026-11-23): every control on the
        # screen and uncovered; at a phone's width the journal, typed into, keeps the typed line in
        # view with nothing over it, and the jot box gives way.
        goto(m, f"{SERVER}/f/home", 5)
        layout(m, who, "Home on a laptop")
        content(m, "document.querySelector('button.customize').click(); return true;", 800)
        layout(m, who, "Edit Home on a laptop")
        content(m, "document.querySelector('button.customize').click(); return true;", 500)
        # **One door to Settings** (2026-11-24): in formicaria's browser it is the gear at the top right
        # of every tab, so the rail does not draw a second; in another browser the rail's is the door.
        doors = content(m, """const b = [...document.querySelectorAll('nav[aria-label="formicaria"] button')].find((x) => x.textContent.trim().endsWith('Settings'));
            return { bridge: document.documentElement.hasAttribute('data-formicaria-bridge'), rail: !!b && b.getClientRects().length > 0 };""") or {}
        check(who, "in formicaria's browser Settings is one gear, not a second in the rail",
              doors.get("bridge") is True and doors.get("rail") is False, str(doors))
        # **The rail folds away** (the owner, 2026-11-24): the page takes the width, one button brings
        # it back, and the choice stays across a reload.
        wide0 = content(m, "return Math.round(document.querySelector('.page').getBoundingClientRect().width)")
        content(m, "document.querySelector('button[aria-label=\"hide the side panel\"]').click(); return true;", 300)
        # The rail slides; ask until the page has its width (a fixed pause read it mid-slide).
        width = "return Math.round(document.querySelector('.page').getBoundingClientRect().width)"
        wide1 = wait_for(m, f"const w = (() => {{ {width} }})(); return w > {wide0 or 0} + 150 ? w : null", 5) \
            or content(m, width)
        layout(m, who, "Home with the rail folded")
        goto(m, f"{SERVER}/f/home", 5)
        kept = content(m, "return !!document.querySelector('nav.rail.folded button[aria-label=\"show the side panel\"]')")
        content(m, "document.querySelector('button[aria-label=\"show the side panel\"]').click(); return true;", 300)
        back = wait_for(m, f"const w = (() => {{ {width} }})(); return Math.abs(w - {wide0 or 0}) <= 2 ? w : null", 5) \
            or content(m, width)
        check(who, "the rail folds away, the page takes the width, and it comes back from one button",
              bool(wide0 and wide1 and back) and wide1 > wide0 + 150 and kept is True and abs(back - wide0) <= 2,
              f"page {wide0} → folded {wide1} → back {back}; kept across a reload: {kept}")
        m.cmd("WebDriver:SetWindowRect", {"width": 420, "height": 860})
        goto(m, f"{SERVER}/f/home", 5)
        layout(m, who, "Home at a phone's width")
        content(m, "document.querySelector('button.customize').click(); return true;", 800)
        layout(m, who, "Edit Home at a phone's width")
        content(m, "document.querySelector('button.customize').click(); return true;", 500)
        content(m, "const c = document.querySelector('section[aria-label^=\"journal, \"] .cm-content'); c.focus(); c.click(); return true;", 500)
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions":
              [a for ch in "\ue010 More about the colony" for a in ({"type": "keyDown", "value": ch}, {"type": "keyUp", "value": ch})]}]})
        m.cmd("WebDriver:ReleaseActions", {})
        time.sleep(1.5)
        focused = content(m, """const h = document.querySelector('.home'); const j = document.querySelector('.capture');
                                return {writing: !!h && h.classList.contains('writing'),
                                        jot: j ? getComputedStyle(j).visibility : 'none'}""") or {}
        check(who, "typing in the journal at a phone's width gives it the screen; the jot box gives way",
              focused.get("writing") is True and focused.get("jot") in ("hidden", "none"), str(focused))
        layout(m, who, "the journal, typed into at a phone's width")
        content(m, "document.activeElement && document.activeElement.blur(); return true;", 800)
        goto(m, f"{SERVER}/f/today", 5)
        layout(m, who, "the Journal page at a phone's width")
        goto(m, f"{SERVER}/f/group/Tasks", 5)
        layout(m, who, "Tasks at a phone's width")
        m.cmd("WebDriver:SetWindowRect", {"width": 1440, "height": 900})
        goto(m, f"{SERVER}/f/home", 5)
        # ＋ New → New board.
        content(m, """[...document.querySelectorAll('nav[aria-label="formicaria"] button')].find((x) => x.textContent.trim() === '＋ New').click(); return true;""", 600)
        items = wait_for(m, "const l = [...document.querySelectorAll('[role=menuitem]')].map((x) => x.textContent.trim()); return l.length ? l : null", 6)
        clicked = content(m, """const b = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.trim() === 'New board'); if (b) b.click(); return !!b;""")
        time.sleep(4)
        print(f"usability: [{who}] ＋ New: menu {items}, New board clicked {clicked}, error {content(m, "return (document.querySelector('.new .error') || {}).textContent || ''")!r}")
        found = bc.post("/api/search", {"query": "Untitled board"}) or []
        beside = content(m, "return !!document.querySelector('aside[aria-label=\"the note beside\"]')")
        check(who, "＋ New makes a board, open beside", any((n.get("title") or "") == "Untitled board" for n in found) and beside,
              f"{[n.get('title') for n in found][:5]}; beside {beside}; " + str(content(m, "return JSON.stringify({items: [...document.querySelectorAll('[role=menuitem]')].map(x => x.textContent.trim()), err: (document.querySelector('.new .error') || {}).textContent || '', open: document.querySelector('.new .plus')?.getAttribute('aria-expanded')})")))
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)


PLACES_JS = """return [...document.querySelectorAll('ol.grid > li.card')].map((li) => {
  const r = li.getBoundingClientRect(); const g = li.querySelector('.move-grip').getBoundingClientRect();
  // The place Home drew it at (`data-place`: column, row, width, height; Firefox folds the style's
  // grid-column and grid-row into one grid-area, so the style is not read).
  const p = (li.dataset.place || '').split(',').map(Number);
  const m = p.length === 4 ? [null, p[0] + 1, p[2], p[1] + 1, p[3]] : null;
  return { ref: li.dataset.ref, x: m ? m[1] : null, w: m ? m[2] : null, y: m ? m[3] : null, h: m ? m[4] : null,
           left: r.left, top: r.top, right: r.right, bottom: r.bottom,
           grip: [g.left + g.width / 2, g.top + g.height / 2] }; });"""


def drag(m, frm: tuple, to: tuple, steps: int = 12) -> None:
    """A real mouse drag in the page: pressed at `frm`, moved in steps, let go at `to` (viewport px)."""
    (x0, y0), (x1, y1) = frm, to
    moves = [{"type": "pointerMove", "duration": 25, "origin": "viewport",
              "x": int(x0 + (x1 - x0) * i / steps), "y": int(y0 + (y1 - y0) * i / steps)} for i in range(1, steps + 1)]
    m.cmd("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse",
          "parameters": {"pointerType": "mouse"}, "actions":
          [{"type": "pointerMove", "duration": 0, "origin": "viewport", "x": int(x0), "y": int(y0)},
           {"type": "pointerDown", "button": 0}, *moves, {"type": "pause", "duration": 150},
           {"type": "pointerUp", "button": 0}]}]})
    m.cmd("WebDriver:ReleaseActions", {})


def press_in_page(m, find_js: str) -> bool:
    """Click an element of the page the way a mouse does (a script's `.click()` is no person's: the
    browser's ← passes over a place nobody touched). `find_js` returns the element, or null."""
    if not content(m, f"const e = (() => {{ {find_js} }})(); if (!e) return false; e.setAttribute('data-press', '1'); return true;"):
        return False
    el = m.cmd("WebDriver:FindElement", {"using": "css selector", "value": "[data-press]"})["value"]
    content(m, "document.querySelector('[data-press]').removeAttribute('data-press'); return true;")
    m.cmd("WebDriver:ElementClick", {"id": next(iter(el.values()))})
    return True


def back_and_forward(m, who: str) -> None:
    """**← and → on formicaria's own pages** (the owner, 2026-11-25: *"If I am in home, select music or
    any other view I cannot simply go back, as a user is used to"*). The address row, and Firefox's ←
    and → with it, is hidden on formicaria's pages; the tab row's own ← and → take their place. From
    Home a place is opened with a real click; the window's ← is drawn and goes back to Home in the
    tab, without a reload, and → forward again."""
    content(m, """[...document.querySelectorAll('nav[aria-label="formicaria"] button')]
                  .find((x) => x.textContent.trim().replace(/^\\S\\s+/, '').startsWith('Home'))?.click(); return true;""")
    wait_for(m, "return location.pathname === '/f/home' || null", 8)
    time.sleep(1.5)
    content(m, "window.__stayed = 2; return true;")
    pressed = press_in_page(m, """return [...document.querySelectorAll('nav[aria-label="formicaria"] button')]
                  .find((x) => x.textContent.trim().replace(/^\\S\\s+/, '').startsWith('Music'));""")
    there = wait_for(m, "return location.pathname === '/f/group/Music' || null", 8)
    time.sleep(1)
    drawn = chrome(m, """const r = (id) => { const b = document.getElementById(id); const x = b?.getBoundingClientRect();
                           return b ? { w: Math.round(x.width), disabled: b.disabled || b.hasAttribute('disabled'),
                                        left: Math.round(x.left) } : null; };
                         const tabs = document.getElementById('tabbrowser-tabs')?.getBoundingClientRect();
                         return { back: r('formicaria-back'), forward: r('formicaria-forward'), tabsLeft: Math.round(tabs?.left ?? -1) };""") or {}
    b = drawn.get("back") or {}
    check(who, "on a page of formicaria's, the tab row shows ← before the tabs, ready to go back",
          bool(pressed) and bool(there) and b.get("w", 0) > 0 and not b.get("disabled") and b.get("left", 9999) < drawn.get("tabsLeft", -1),
          f"Music opened {there}; {drawn}")
    click_in_window(m, "#formicaria-back")
    back = wait_for(m, "return (location.pathname === '/f/home' && window.__stayed === 2) || null", 8)
    check(who, "← goes back to Home, in the same tab and without a reload", bool(back),
          str(content(m, "return location.pathname + ' ' + window.__stayed")))
    click_in_window(m, "#formicaria-forward")
    fwd = wait_for(m, "return (location.pathname === '/f/group/Music' && window.__stayed === 2) || null", 8)
    check(who, "→ goes forward to the place left", bool(fwd), str(content(m, "return location.pathname + ' ' + window.__stayed")))


def journal_pressed_low(m, who: str) -> None:
    """**Anywhere in the journal's box starts writing** (the owner, 2026-11-28: *"when I am on top of
    the journal field in home and click to start writing it does not work everywhere, I am forced to
    go high up on the note"*). On Home, a real mouse click near the bottom of the journal's box, below
    its lines: the caret is in the entry, at its end, and typing lands there."""
    goto(m, f"{SERVER}/f/home", 5)
    wait_for(m, "return !!document.querySelector('.journal-card .writing .cm-content') || null", 10)
    content(m, "document.activeElement?.blur?.(); document.querySelector('.journal-card')?.scrollIntoView({ block: 'center' }); return true;")
    time.sleep(0.5)
    box = content(m, """const w = document.querySelector('.journal-card .writing'); const ls = w ? w.querySelectorAll('.cm-line') : [];
        const c = ls[ls.length - 1]; if (!w || !c) return null; const r = w.getBoundingClientRect(); const t = c.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.bottom - 8, lines: t.bottom, height: r.height };""")
    if not box:
        check(who, "Home shows the journal's box", False)
        return
    # The press is where only the box is, not a line (a box a few lines tall would put it on one).
    m.cmd("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse",
          "parameters": {"pointerType": "mouse"}, "actions": [
              {"type": "pointerMove", "duration": 0, "origin": "viewport", "x": int(box["x"]), "y": int(box["y"])},
              {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
    m.cmd("WebDriver:ReleaseActions", {})
    time.sleep(0.5)
    inside = content(m, """const c = document.querySelector('.journal-card .writing .cm-content');
        return !!c && (c.contains(document.activeElement) || document.activeElement === c);""")
    # Typed, as a person would next: it lands at the end of the entry. Then taken back.
    keys = [a for ch in "zq" for a in ({"type": "keyDown", "value": ch}, {"type": "keyUp", "value": ch})]
    m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions": keys}]})
    m.cmd("WebDriver:ReleaseActions", {})
    time.sleep(0.5)
    text = content(m, "return document.querySelector('.journal-card .writing .cm-content')?.textContent ?? ''") or ""
    back = [a for _ in range(2) for a in ({"type": "keyDown", "value": "\ue003"}, {"type": "keyUp", "value": "\ue003"})]
    m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions": back}]})
    m.cmd("WebDriver:ReleaseActions", {})
    check(who, "a click low in the journal's box, below its lines, starts writing at the end of the entry",
          box["y"] > box["lines"] and inside is True and text.endswith("zq"), f"{box}; focused {inside}; text ends {text[-40:]!r}")


def home_arranged(m, who: str) -> None:
    """**Home arranged by hand** (the owner, 2026-11-25: *"why can't I move the options I add to home
    wherever I want … including size and position"*). With a real mouse, in formicaria's browser: a
    card dragged by its ⠿ onto another's place takes it and the other makes way; its corner dragged
    makes it wider and taller, a column and a row at a time; no two cards overlap; both stay after a
    reload; Tidy up leaves nothing overlapping; the layout guard passes."""
    goto(m, f"{SERVER}/f/home", 5)
    wait_for(m, "return document.querySelectorAll('ol.grid > li.card .move-grip').length >= 3 || null", 10)
    before = content(m, PLACES_JS) or []
    print(f"usability: [{who}] Home's places before: {[(p['ref'], p['x'], p['y'], p['w'], p['h']) for p in before]}")

    def overlapping(ps: list) -> list:
        return [(a["ref"], b["ref"]) for i, a in enumerate(ps) for b in ps[i + 1:]
                if a["left"] < b["right"] - 2 and b["left"] < a["right"] - 2 and a["top"] < b["bottom"] - 2 and b["top"] < a["bottom"] - 2]

    # The last card on the grid, dragged by its grip to where the first one is.
    first = min(before, key=lambda p: (p["y"] or 0, p["x"] or 0)) if before else None
    last = max(before, key=lambda p: (p["y"] or 0, p["x"] or 0)) if before else None
    if not first or not last or first["ref"] == last["ref"]:
        check(who, "Home has cards to arrange", False, str(before)[:200])
        return
    off = (last["grip"][0] - last["left"], last["grip"][1] - last["top"])
    drag(m, last["grip"], (first["left"] + off[0], first["top"] + off[1]))
    time.sleep(2)
    after = content(m, PLACES_JS) or []
    moved = next((p for p in after if p["ref"] == last["ref"]), {})
    other = next((p for p in after if p["ref"] == first["ref"]), {})
    check(who, "a card dragged by its grip takes the place it is dropped on, and the other makes way",
          moved.get("x") == first["x"] and moved.get("y") == first["y"] and (other.get("x"), other.get("y")) != (first["x"], first["y"])
          and not overlapping(after),
          f"{last['ref']} → {moved.get('x')},{moved.get('y')} (wanted {first['x']},{first['y']}); {first['ref']} now "
          f"{other.get('x')},{other.get('y')}; overlapping {overlapping(after)}")
    # Its corner, dragged two columns right and two rows down.
    corner = content(m, f"""const li = document.querySelector('ol.grid > li.card[data-ref={json.dumps(last["ref"])}]');
        const g = li.querySelector('.grip.xy').getBoundingClientRect(); const grid = li.parentElement.getBoundingClientRect();
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        return {{ x: g.left + g.width / 2, y: g.top + g.height / 2, col: (grid.width + 0.75 * rem) / 12, row: 3.25 * rem }};""") or {}
    w0, h0 = moved.get("w") or 0, moved.get("h") or 0
    if corner:
        drag(m, (corner["x"], corner["y"]), (corner["x"] + 2 * corner["col"], corner["y"] + 2 * corner["row"]))
        time.sleep(2)
    sized = next((p for p in content(m, PLACES_JS) or [] if p["ref"] == last["ref"]), {})
    want_w = min(12 - (sized.get("x") or 1) + 1, w0 + 2)
    check(who, "a card's corner dragged makes it wider and taller, a column and a row at a time",
          sized.get("w") == want_w and sized.get("h") == h0 + 2, f"{w0}x{h0} → {sized.get('w')}x{sized.get('h')} (wanted {want_w}x{h0 + 2})")
    goto(m, f"{SERVER}/f/home", 5)
    wait_for(m, f"return !!document.querySelector('ol.grid > li.card[data-ref={json.dumps(last['ref'])}]') || null", 10)
    time.sleep(1.5)
    kept = next((p for p in content(m, PLACES_JS) or [] if p["ref"] == last["ref"]), {})
    check(who, "Home keeps a card's place and size across a reload",
          (kept.get("x"), kept.get("y"), kept.get("w"), kept.get("h")) == (sized.get("x"), sized.get("y"), sized.get("w"), sized.get("h")),
          f"after the reload {kept}; before {sized}")
    layout(m, who, "Home, arranged by hand")
    content(m, "document.querySelector('button.customize').click(); return true;", 600)
    content(m, "[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Tidy up')?.click(); return true;", 2000)
    tidied = content(m, PLACES_JS) or []
    check(who, "Tidy up leaves no two cards overlapping", bool(tidied) and not overlapping(tidied), str(overlapping(tidied)))
    content(m, "document.querySelector('button.customize').click(); return true;", 500)

def first_hour_basics(ff: Path, work: Path) -> None:
    """**What a computer had lost, back** (`ui-audit-2026-11-22.md`, U1): search from the Notes page;
    Ctrl+K and `/` as real key presses, opening formicaria's search and not the browser's own; a note
    deleted in its tab, offered back with Undo on the tab in front, and Ctrl+Z; Escape closing a
    note's Options; Recently deleted in the chooser; tab titles that name the page."""
    who = "someone in their first hour"
    made = bc.post("/api/create_notes", {"notes": [
        {"title": "Harvester ants", "body": "They store seeds.\n", "props": {}},
        {"title": "A note to throw away", "body": "Nothing much.\n", "props": {}}]})
    keep, drop = made[0]["id"], made[1]["id"]
    m = launch(ff, work / "profile-basics", f"{SERVER}/f/group/Library",
               'user_pref("browser.window.width", 1440);\nuser_pref("browser.window.height", 900);\n')
    def key(*keys: str) -> None:
        down = [{"type": "keyDown", "value": k} for k in keys]
        up = [{"type": "keyUp", "value": k} for k in reversed(keys)]
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions": down + up}]})
        m.cmd("WebDriver:ReleaseActions")
    def findbar_open() -> bool:
        return bool(chrome(m, "const f = gBrowser.getCachedFindBar && gBrowser.getCachedFindBar(); return !!(f && !f.hidden);"))
    try:
        time.sleep(7)
        # Search from the Notes page: the field is there, typing finds the note.
        typed = content(m, """const f = document.querySelector('input[aria-label="search notes"]');
                              if (!f) return false; f.focus(); return true;""")
        check(who, "the Notes page has a search field", bool(typed))
        if typed:
            m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions":
                  [a for ch in "harvester" for a in ({"type": "keyDown", "value": ch}, {"type": "keyUp", "value": ch})]}]})
            m.cmd("WebDriver:ReleaseActions")
            found = wait_for(m, "const r = document.querySelector('[aria-label=\"search results\"]'); return r && r.textContent.includes('Harvester ants') ? r.textContent.slice(0, 80) : null", 10)
            check(who, "typing in it finds the note", bool(found))
            key("\ue00c")
        # A post's text is seen (no mask hiding it): the pixel under its first line is the text's
        # colour somewhere, read from a picture of the page.
        seen_text = content(m, """const p = [...document.querySelectorAll('.post .preview')].find((e) => e.textContent.includes('They store seeds'));
                                  return p ? getComputedStyle(p).maskImage : 'no preview';""")
        check(who, "a post's text shows in Notes, not masked away", seen_text in ("none", ""), str(seen_text))
        # Ctrl+K and / on a note's page.
        goto(m, f"{SERVER}/f/note/{keep}", 5)
        content(m, "document.activeElement && document.activeElement.blur(); document.body.focus(); return true;")
        key("\ue009", "k"); time.sleep(1)
        box = content(m, "return !!document.querySelector('[role=dialog][aria-label=\"search notes\"]')")
        check(who, "Ctrl+K on a note's page opens the search", bool(box))
        key("\ue00c"); time.sleep(0.5)
        still_note = content(m, "return location.pathname")
        check(who, "Escape puts the search away and leaves the note open", still_note.startswith("/f/note/"), still_note)
        key("/"); time.sleep(1)
        box = content(m, "return !!document.querySelector('[role=dialog][aria-label=\"search notes\"]')")
        check(who, "/ opens formicaria's search, not the browser's find bar", bool(box) and not findbar_open(),
              f"search {box}, find bar {findbar_open()}")
        key("\ue00c"); time.sleep(0.5)
        # Escape closes a note's Options.
        content(m, "document.querySelector('button[aria-label=\"note options\"]').click(); return true;")
        time.sleep(0.7)
        key("\ue00c"); time.sleep(0.7)
        still = content(m, "return !!document.querySelector('.options-window')")
        check(who, "Escape closes a note's Options", not still)
        # Delete a note in its own tab; the Notes tab in front offers it back.
        notes_tab = m.cmd("WebDriver:GetWindowHandle")
        notes_tab = notes_tab.get("value", notes_tab) if isinstance(notes_tab, dict) else notes_tab
        goto(m, f"{SERVER}/f/group/Library", 5)
        win = m.cmd("WebDriver:NewWindow", {"type": "tab"})
        win = win.get("value", win) if isinstance(win, dict) else win
        m.cmd("WebDriver:SwitchToWindow", {"handle": win["handle"] if isinstance(win, dict) else win})
        m.cmd("WebDriver:Navigate", {"url": f"{SERVER}/f/note/{drop}"})
        time.sleep(4)
        content(m, """document.querySelector('button[aria-label="note options"]').click();
                      setTimeout(() => [...document.querySelectorAll('button.opt')].find((b) => b.textContent.trim() === 'Delete')?.click(), 500);
                      setTimeout(() => [...document.querySelectorAll('button.danger')].find((b) => b.textContent.trim() === 'Delete')?.click(), 1200);
                      return true;""")
        time.sleep(3)
        gone = bc.post("/api/get", {"id": drop})
        check(who, "set up: the note is deleted", not (gone or {}).get("id"), str(gone)[:120])
        m.cmd("WebDriver:SwitchToWindow", {"handle": notes_tab})
        toast = wait_for(m, "const t = [...document.querySelectorAll('[role=status]')].find((e) => e.textContent.includes('Deleted')); return t ? t.textContent : null", 8)
        check(who, "the tab in front offers it back: Deleted “…” · Undo", bool(toast) and "Undo" in (toast or ""), str(toast))
        content(m, "document.activeElement && document.activeElement.blur(); return true;")
        key("\ue009", "z"); time.sleep(3)
        back = (bc.post("/api/get", {"id": drop}) or {}).get("id") == drop
        check(who, "Ctrl+Z puts the note back", back)
        # Deleted in the same tab, after moving around in it: Back brings the page before out of the
        # browser's cache, and it says so too.
        goto(m, f"{SERVER}/f/note/{drop}", 4)
        content(m, """document.querySelector('button[aria-label="note options"]').click();
                      setTimeout(() => [...document.querySelectorAll('button.opt')].find((b) => b.textContent.trim() === 'Delete')?.click(), 500);
                      setTimeout(() => [...document.querySelectorAll('button.danger')].find((b) => b.textContent.trim() === 'Delete')?.click(), 1200);
                      return true;""")
        time.sleep(3)
        toast = wait_for(m, "const t = [...document.querySelectorAll('[role=status]')].find((e) => e.textContent.includes('Deleted')); return t ? location.pathname + ': ' + t.textContent : null", 8)
        check(who, "deleted in the same tab, the page it goes back to offers Undo", bool(toast), str(toast))
        content(m, "const b = [...document.querySelectorAll('[role=status] button')].find((e) => e.textContent.trim() === 'Undo'); if (b) b.click(); return !!b;")
        time.sleep(2)
        check(who, "its Undo puts the note back", (bc.post("/api/get", {"id": drop}) or {}).get("id") == drop)
        # Recently deleted, from the chooser.
        goto(m, f"{SERVER}/f/group/Library", 5)
        content(m, "document.querySelector('button[aria-label=\"switch this tab to another feature\"]').click(); return true;")
        time.sleep(0.6)
        listed = content(m, "return [...document.querySelectorAll('[role=menuitem]')].some((b) => b.textContent.trim() === 'Recently deleted…')")
        check(who, "Recently deleted is in the chooser", bool(listed))
        key("\ue00c")
        # **`[[` finds a note** (the shell, P2a; U2): typed in a note being written, the finder opens and
        # Enter puts in a link.
        made2 = bc.post("/api/create_notes", {"notes": [{"title": "Linking here", "body": "Start.\n", "props": {}}]})
        lid = made2[0]["id"]
        goto(m, f"{SERVER}/f/note/{lid}", 5)
        content(m, "document.querySelector('.read p').click(); return true;", 800)
        key("")  # End: the caret after the text
        for ch in " [[Harv":
            key(ch)
        offered = wait_for(m, "const l = [...document.querySelectorAll('[role=listbox]')].find((e) => e.getBoundingClientRect().width > 0); return l ? l.textContent.slice(0, 80) : null", 6)
        check(who, "typing [[ in a note offers the notes to link", bool(offered) and "Harvester" in (offered or ""), str(offered))
        key(""); time.sleep(1.5)  # Enter
        key(""); time.sleep(2)    # Escape: out of the editor, saved
        body = (bc.post("/api/get", {"id": lid}) or {}).get("body", "")
        check(who, "Enter puts in a link to it", "(note:" in body and "[[" not in body, body[-120:])
        # **Every section can be a table** (the shell, P2a).
        bc.post("/api/create_notes", {"notes": [{"title": "Order the nest", "body": "", "props": {"status": "todo"}}]})
        goto(m, f"{SERVER}/f/group/Tasks", 5)
        content(m, "const g = document.querySelector('[role=group][aria-label=\"view as\"]'); const b = g && [...g.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Table'); if (b) b.click(); return !!b;")
        table = wait_for(m, "return document.querySelector('table') ? document.querySelector('table').textContent.slice(0, 120) : null", 10)
        check(who, "Tasks can be seen as a table", bool(table) and "Order the nest" in table, str(table))
        # Tab titles.
        for path, want in [("/f/new", "New tab"), ("/f/settings", "Settings")]:
            goto(m, f"{SERVER}{path}", 4)
            t = content(m, "return document.title")
            check(who, f"{path} is named “{want}” in its tab", t.startswith(want), t)
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)


def first_hour_walk(ff: Path, work: Path) -> None:
    """**The first hour, walked** (the audit, 2026-11-22): each task tried the way the mainstream
    apps do it, in formicaria's browser, and what happened written to `work/audit-walk.json`. On
    request only (`FM_USABILITY_ONLY=audit`): a gap here is a finding, not a failed release; a task
    fixed becomes an ordinary check."""
    made = bc.post("/api/create_notes", {"notes": [{"title": "Walk note", "body": "Some text to read.\n", "props": {}}]})
    nid = made[0]["id"]
    m = launch(ff, work / "profile-walk", f"{SERVER}/f/group/Library",
               'user_pref("browser.window.width", 1440);\nuser_pref("browser.window.height", 900);\n')
    walk = []
    def run(task: str) -> None:
        try:
            r = m.cmd("WebDriver:ExecuteAsyncScript", {"args": [task], "script":
                      "const done = arguments[arguments.length - 1]; (async function() {" + AUDIT_JS + "}).apply(null, arguments).then(done, (e) => done({task: arguments[0], ok: false, said: String(e)}));"})
            v = r["value"] if isinstance(r, dict) and "value" in r else r
        except Exception as e:  # noqa: BLE001
            v = {"task": task, "ok": False, "said": repr(e)[:200]}
        walk.append(v)
        print(f"usability: audit {'yes' if v.get('ok') else 'NO '} {task}: {v.get('said', '')} ({v.get('clicks', 0)} clicks)", flush=True)
    def key(*keys: str) -> None:
        down = [{"type": "keyDown", "value": k} for k in keys]
        up = [{"type": "keyUp", "value": k} for k in reversed(keys)]
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions": down + up}]})
        m.cmd("WebDriver:ReleaseActions")
    try:
        m.cmd("WebDriver:SetTimeouts", {"script": 60000})
        time.sleep(8)
        run("search-visible")
        run("own-view")
        # Ctrl+K and / as real key presses: what opens?
        key("\ue009", "k"); time.sleep(1.5)
        opened = content(m, "const d=[...document.querySelectorAll('[role=dialog], [role=combobox], [role=listbox]')].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute('aria-label')||e.className); const a=document.activeElement; if (a && a.getAttribute('aria-label')==='search notes') d.push('search notes (focused)'); return d.join(', ')")
        focus = chrome(m, "return document.commandDispatcher.focusedElement?.id || document.activeElement?.id || ''")
        walk.append({"task": "ctrl-k", "ok": bool(opened), "said": opened or f"nothing in the page; the window's focus went to {focus or 'the page'}"})
        print(f"usability: audit {'yes' if opened else 'NO '} ctrl-k: {walk[-1]['said']}", flush=True)
        key("\ue00c")
        goto(m, f"{SERVER}/f/note/{nid}", 5)
        run("history")
        run("link-suggest")
        key("\ue00c")
        goto(m, f"{SERVER}/f/note/{nid}", 5)
        run("delete-undo")
        key("\ue009", "z"); time.sleep(2)
        back = (bc.post("/api/get", {"id": nid}) or {}).get("id") == nid if True else False
        walk.append({"task": "ctrl-z-restores", "ok": back, "said": "the note came back" if back else "Ctrl+Z after deleting: the note stays deleted"})
        print(f"usability: audit {'yes' if back else 'NO '} ctrl-z-restores: {walk[-1]['said']}", flush=True)
        (work / "audit-walk.json").write_text(json.dumps(walk, indent=1))
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        print(f"usability: audit walk stopped: {e!r}"[:300])
    bc.stop(ff)


def previous_release() -> str | None:
    """The newest release tag before this tree: what a person updating comes from."""
    r = subprocess.run(["git", "describe", "--tags", "--abbrev=0", "--match", "v*", "HEAD"], cwd=ROOT,
                       capture_output=True, text=True)
    return r.stdout.strip() or None


def after_an_update(ff: Path) -> None:
    """**Updated, and everything there at the first start** (2026-11-19; the owner, after 0.55.0's
    Settings was nowhere: *"One should update and have everything there automatically and in a
    reasonable time. Full stop."*). The browser holds the previous release's kit, as an update leaves
    it; formicaria opens it as the launcher does, and at that first start the kit must be this one,
    Settings in the tab row and working, and nothing left waiting for another restart."""
    who = "after an update, at the first start"
    bc.stop(ff)
    # **An older add-on in the browser first** (2026-11-28: a person's browser ran mid-November's add-on
    # through every update, because each build said 1.5.0 and Firefox ignores a new file of the same
    # version): the profile runs a 1.5.0 build, as theirs did, before formicaria updates it.
    import zipfile
    now_xpi = ROOT / "ui" / "dist" / "addon" / "formicaria.xpi"
    want = json.loads(zipfile.ZipFile(now_xpi).read("manifest.json"))["version"]
    older = ff.parent / "formicaria-older.xpi"
    with zipfile.ZipFile(now_xpi) as zin, zipfile.ZipFile(older, "w") as zout:
        for i in zin.infolist():
            b = zin.read(i.filename)
            if i.filename == "manifest.json":
                mf = json.loads(b)
                mf["version"] = "1.5.0"
                b = json.dumps(mf).encode()
            zout.writestr(i.filename, b)
        # Its mark: a file only the older one has, so what runs after the update is told apart by what
        # it is, not by the number it says.
        zout.writestr("older.txt", "the add-on from before the update")
    # A browser that has only ever had the older one: Firefox will not step an add-on down (this
    # build's, installed by the personas before, is higher), so the test profile's add-on records go.
    prof = ff.parent / "profile"
    shutil.rmtree(prof / "extensions", ignore_errors=True)
    for f in ("extensions.json", "addonStartup.json.lz4"):
        (prof / f).unlink(missing_ok=True)
    pol_file = next(ff.rglob("distribution/policies.json"))
    pol = json.loads(pol_file.read_text())
    pol["policies"]["ExtensionSettings"][ADDON]["install_url"] = older.as_uri()
    pol_file.write_text(json.dumps(pol))
    run = subprocess.Popen([str(ff / "firefox"), "--headless", "--no-remote", "--profile", str(ff.parent / "profile"),
                            "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(14)
    run.terminate()
    try:
        run.wait(30)
    except subprocess.TimeoutExpired:
        run.kill()
    bc.stop(ff)
    try:
        had = [a for a in json.loads((ff.parent / "profile" / "extensions.json").read_text())["addons"]
               if a["id"] == ADDON][0]["version"]
    except (OSError, ValueError, IndexError, KeyError):
        had = None
    check(who, "before the update the browser runs an older add-on (1.5.0)", had == "1.5.0", f"it runs {had}")
    tag = previous_release()
    old = subprocess.run(["git", "show", f"{tag}:browser/kit/formicaria.cfg"], cwd=ROOT,
                         capture_output=True, text=True).stdout if tag else ""
    (ff / "formicaria.cfg").write_text(old or "// an older kit\n")
    (ff / "formicaria" / "kit-stamp").write_text("0000000000000000")
    check(who, "the browser starts on the previous release's kit", not bc.post("/api/browser_status").get("kit_current"),
          f"kit from {tag}")
    t0 = time.time()
    bc.post("/api/browser_open")
    m = bc.Marionette()
    m.cmd("WebDriver:NewSession", {"capabilities": {}})
    seen = "no button"
    for _ in range(60):
        seen = chrome(m, """
          const b = document.getElementById('formicaria-settings');
          if (!b) return 'no button';
          const r = b.getBoundingClientRect();
          return r.width > 0 && r.height > 0 ? 'drawn' : 'not drawn';""")
        if seen == "drawn":
            break
        time.sleep(0.5)
    took = time.time() - t0
    st = bc.post("/api/browser_status")
    check(who, "this release's kit is in place at once", st.get("kit_current") is True, json.dumps(st)[:300])
    check(who, "Settings is in the tab row at the first start, within 10 s", seen == "drawn" and took < 10,
          f"{seen} after {took:.1f} s")
    if seen == "drawn":
        pressed = click_in_window(m, "#formicaria-settings")
        time.sleep(3)
        shown = chrome(m, "return window.gBrowser.selectedBrowser.currentURI.spec")
        check(who, "and it opens Settings", pressed == "pressed" and shown.startswith(f"{SERVER}/f/settings"),
              f"{pressed}; shown {shown}")
    # **The ant too, and what its panel offers** (the owner on 0.63.7, 2026-11-28: *"no ant on the
    # left"*, and the private window could not be found): in the tab row, drawn, and its panel with
    # this release's rows.
    ant = "no ant"
    for _ in range(40):
        ant = chrome(m, """const CUI = window.CustomizableUI;
          const id = 'browser_formicaria-org_github_io-browser-action';
          const b = document.getElementById(id); const r = b?.getBoundingClientRect();
          return JSON.stringify({ area: CUI.getPlacementOfWidget(id)?.area ?? null, w: r ? Math.round(r.width) : 0 });""")
        if '"area":"TabsToolbar"' in ant and '"w":0' not in ant:
            break
        time.sleep(0.5)
    m.cmd("Marionette:SetContext", {"value": "chrome"})
    runs = m.cmd("WebDriver:ExecuteAsyncScript", {"args": [ADDON], "scriptTimeout": 15000, "script": """
        const [id, done] = arguments;
        const { AddonManager } = ChromeUtils.importESModule('resource://gre/modules/AddonManager.sys.mjs');
        AddonManager.getAddonByID(id).then((a) => done(a ? a.version : null), () => done(null));"""})
    runs = runs.get("value") if isinstance(runs, dict) else runs
    m.cmd("Marionette:SetContext", {"value": "content"})
    host_now = chrome(m, f"return WebExtensionPolicy.getByID('{ADDON}')?.mozExtensionHostname")
    m.cmd("Marionette:SetContext", {"value": "chrome"})
    still_old = m.cmd("WebDriver:ExecuteAsyncScript", {"args": [f"moz-extension://{host_now}/older.txt"], "scriptTimeout": 10000,
        "script": """const [u, done] = arguments; fetch(u).then((r) => done(r.ok), () => done(false));"""})
    still_old = still_old.get("value") if isinstance(still_old, dict) else still_old
    m.cmd("Marionette:SetContext", {"value": "content"})
    check(who, f"after the update the browser runs this build's add-on ({want}), not the older one",
          runs == want and still_old is False, f"it runs {runs}; the older one's mark {'is' if still_old else 'is not'} there")
    check(who, "the ant is in the tab row at the first start after the update", '"area":"TabsToolbar"' in ant and '"w":0' not in ant, ant)
    host = chrome(m, f"return WebExtensionPolicy.getByID('{ADDON}')?.mozExtensionHostname")
    rows = ""
    if host:
        chrome(m, """const sp = Services.scriptSecurityManager.getSystemPrincipal();
            gBrowser.selectedTab = gBrowser.addTab(arguments_0, { triggeringPrincipal: sp });""".replace(
            "arguments_0", json.dumps(f"moz-extension://{host}/launcher.html")))
        time.sleep(2)
        hs = m.cmd("WebDriver:GetWindowHandles")
        hs = hs if isinstance(hs, list) else hs.get("value", hs)
        m.cmd("WebDriver:SwitchToWindow", {"handle": hs[-1]})
        rows = content(m, "return document.body.innerText") or ""
    check(who, "the ant's panel offers New private window after the update", "New private window" in rows, rows[:200])
    time.sleep(5)  # the background preparation, had it anything to do, has started by now
    st = bc.post("/api/browser_status")
    check(who, "nothing is left waiting for another restart", not st.get("update_ready"), json.dumps(st)[:300])
    try:
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception:  # noqa: BLE001 - the connection goes with the browser
        pass
    for _ in range(60):
        if not bc.procs_under(ff):
            break
        time.sleep(0.5)
    bc.stop(ff)


# **Real pages, kept through the app** (the owner, 2026-11-17: *"test with known pages with different
# contents ranging from images to video and sound: Wikipedia is perfect"*; *"check inside the app, not
# only stand alone"*). Free-licensed, stable addresses. Each: the page, the candidate to pick (a part of
# its label), which of those (a page with several: not always the first), how many it must list at
# least, what to keep, where it goes.
WIKI_MEDIA = [
    ("Ode to Joy: its recording, as MP3", "https://en.wikipedia.org/wiki/Ode_to_Joy", "Audio:", 0, 1, "mp3", "Music"),
    # **Many in one page** (the owner: *"include instances where there are many contents in a single
    # page"*): four recordings; all listed, the second kept (a short one: the third is a 141 MB FLAC, whose download time is the network's), and it is the second that is kept.
    ("Toccata and Fugue: the second of its recordings, as served",
     "https://en.wikipedia.org/wiki/Toccata_and_Fugue_in_D_minor,_BWV_565", "Audio:", 1, 4, "audio", "Music"),
    ("Ant Bed With Ants (Commons): the video at 240p",
     "https://commons.wikimedia.org/wiki/File:Ant_Bed_With_Ants.webm", "Video:", 0, 1, "video", "Videos"),
]
WIKI_PAGE = ("Ant: the article and its pictures", "https://en.wikipedia.org/wiki/Ant")
TOOLS_CACHE = bc.CACHE / "media-tools"


def handles(m) -> list:
    h = m.cmd("WebDriver:GetWindowHandles")
    return h["value"] if isinstance(h, dict) else h


def new_tab(m, url: str, settle: float = 6) -> str:
    """A new tab showing `url`, made from a tab that still exists: the kit closes the tabs a privacy
    extension opens on install, and the session may have been standing in one of them."""
    m.cmd("WebDriver:SwitchToWindow", {"handle": handles(m)[0]})
    r = m.cmd("WebDriver:NewWindow", {"type": "tab"})
    h = (r.get("value") or r)["handle"] if isinstance(r, dict) else handles(m)[-1]
    m.cmd("WebDriver:SwitchToWindow", {"handle": h})
    goto(m, url, settle)
    return h


def handles_where(m, part: str) -> str | None:
    for h in handles(m):
        m.cmd("WebDriver:SwitchToWindow", {"handle": h})
        if part in m.cmd("WebDriver:GetCurrentURL")["value"]:
            return h
    return None


def close_tabs(m, *parts: str) -> None:
    """Closes the tabs showing any of `parts` (a case's page and its sheet), keeping one tab open."""
    for h in handles(m):
        m.cmd("WebDriver:SwitchToWindow", {"handle": h})
        if any(p in m.cmd("WebDriver:GetCurrentURL")["value"] for p in parts) and len(handles(m)) > 1:
            m.cmd("WebDriver:CloseWindow")
    m.cmd("WebDriver:SwitchToWindow", {"handle": handles(m)[0]})


def ask_addon(m, host: str, page_part: str, kind: str, wait_ms: int = 60000):
    """The ant's panel, opened as a page, asks the add-on to act on the tab showing `page_part`; what
    the add-on answered. In a tab of its own: never over the page it is about."""
    new_tab(m, f"moz-extension://{host}/launcher.html", 2)
    m.cmd("WebDriver:SetTimeouts", {"script": wait_ms})
    r = m.cmd("WebDriver:ExecuteAsyncScript", {"args": [page_part, kind], "scriptTimeout": wait_ms, "script": """
        const [part, kind, done] = arguments;
        const b = window.browser || (window.wrappedJSObject || {}).browser;
        b.tabs.query({}).then((ts) => {
          const t = ts.find((x) => (x.url || '').includes(part));
          if (!t) return done('no tab');
          b.runtime.sendMessage({ type: kind, tab: t.id }).then((r) => done(JSON.stringify({ r: r ?? null, tab: t.url, status: t.status })), (e) => done(JSON.stringify({ r: String(e), tab: t.url })));
        });"""})
    v = r.get("value") if isinstance(r, dict) else r
    try:
        out = json.loads(v)
    except (ValueError, TypeError):
        return v
    if isinstance(out, dict) and "tab" in out:
        say_tab = out.get("tab")
        out = out.get("r")
        if isinstance(out, dict):
            out["_tab"] = say_tab
        else:
            out = {"ok": False, "error": str(out), "_tab": say_tab}
    return out


def media_saver(ff: Path, work: Path) -> None:
    """Pages of Wikipedia and Commons, their sound and video kept through formicaria's browser: the
    add-on reads the live page, the Save media sheet is clicked, the server's tools fetch and file."""
    who = "someone keeping media from Wikipedia"
    m = launch(ff, work / "profile-media", f"{SERVER}/f/group/Library")
    try:
        time.sleep(5)
        host = chrome(m, f"return WebExtensionPolicy.getByID('{ADDON}')?.mozExtensionHostname")
        cases = [c for c in WIKI_MEDIA if os.environ.get("FM_WIKI_CASES", "all") == "all"
                 or any(k in c[0] for k in os.environ["FM_WIKI_CASES"].split(","))]
        for what_case, page, pick, nth, least, keep, into in cases:
            close_tabs(m, "/f/media", "wikipedia.org", "wikimedia.org", "moz-extension:")
            new_tab(m, page)
            ask_addon(m, host, page.split("/wiki/")[1][:20], "save-media")
            time.sleep(3)
            if not handles_where(m, "/f/media"):
                check(who, f"{what_case}: the Save media sheet opens", False, "no /f/media tab")
                continue
            listed = wait_for(m, f"return [...document.querySelectorAll('input[name=candidate]')].map(i=>i.parentElement.textContent.trim())", 20) or []
            matching = [x for x in listed if pick in x]
            check(who, f"{what_case}: the sheet lists all {least}+ of them", len(matching) >= least, f"listed: {listed}")
            chosen = content(m, f"""const l=[...document.querySelectorAll('input[name=candidate]')].filter(i=>i.parentElement.textContent.includes({json.dumps(pick)}))[{nth}];
                                   if(l) l.click(); return l ? l.parentElement.textContent.trim() : null;""")
            check(who, f"{what_case}: the one wanted can be chosen", bool(chosen), f"listed: {listed}")
            if not chosen:
                continue
            # Looked at (the tools fetched the first time: allow a few minutes).
            seen = wait_for(m, "return !!document.querySelector('input[name=what]') || (document.querySelector('[role=alert]')||{}).textContent", 600)
            if seen is not True:
                check(who, f"{what_case}: it is looked at", False, str(seen))
                continue
            label = {"mp3": "The sound as MP3", "audio": "The sound, as the site serves it", "video": "The video"}[keep]
            content(m, f"""const r=[...document.querySelectorAll('input[name=what]')].find(i=>i.parentElement.textContent.includes({json.dumps(label)})); if(r) r.click();""")
            time.sleep(1)
            if keep == "video":
                content(m, "const s=document.querySelector('select[aria-label=\"video quality\"]'); if(s){const o=[...s.options].map(o=>+o.value).filter(v=>v>=240).sort((a,b)=>a-b)[0]; if(o){s.value=String(o); s.dispatchEvent(new Event('change',{bubbles:true}));}}")
            content(m, "[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Save').click()")
            done = wait_for(m, f"const t=document.body.innerText; return t.includes('Saved in {into}') ? 'ok' : (t.match(/Not saved[^\\n]*/)||[null])[0]", 600)
            said = "" if done == "ok" else content(m, "return document.body.innerText.slice(-400)")
            check(who, f"{what_case}: the sheet says it is saved in {into}", done == "ok", f"{done}; the sheet: {said!r}")
            lib = bc.post("/api/music_library" if into == "Music" else "/api/video_library")
            mine = [n for n in lib if page.split("/wiki/")[1].split(":")[-1][:12] in json.dumps(n)]
            check(who, f"{what_case}: its note is in {into}, with where it came from", bool(mine), f"{len(lib)} notes")
            # The one chosen, not another of the page's: its file's name is in the note's source.
            name = chosen.split(":", 1)[-1].strip()[:20]
            check(who, f"{what_case}: it is the one chosen", any(name.split(".")[0][:12] in json.dumps(n) for n in mine),
                  f"chose {chosen!r}; notes {[n.get('props', {}).get('source') for n in mine]}")
            if mine and keep == "mp3":
                ref = mine[0]["props"].get("audio", "")
                with urllib.request.urlopen(f"{SERVER}/api/blob/{ref}", timeout=30) as r:
                    head = r.read(3)
                check(who, f"{what_case}: the file kept is an MP3", head in (b"ID3",) or head[:1] == b"\xff", repr(head))
        # **A saved song played, as a person plays it** (the owner, 2026-11-20: *"the music view is not
        # playing when I click play … test both anyway"*): Music, *play* pressed the way a mouse
        # presses it (a script's click carries no gesture, which autoplay rules may refuse), then what
        # the player bar shows eight seconds later.
        if os.environ.get("FM_WIKI_CASES", "all") in ("all", "play"):
            close_tabs(m, "/f/media", "wikipedia.org", "wikimedia.org", "moz-extension:")
            new_tab(m, f"{SERVER}/f/group/Music")
            song = wait_for(m, "const b=[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||'').startsWith('play ')); return b ? b.getAttribute('aria-label') : null", 30)
            check(who, "a song saved here is in Music with its play button", bool(song),
                  str(content(m, "return document.body.innerText.slice(0, 300)")))
            if song:
                try:
                    el = m.cmd("WebDriver:FindElement", {"using": "css selector",
                                                         "value": 'button[aria-label^="play "]'})["value"]
                    m.cmd("WebDriver:ElementClick", {"id": next(iter(el.values()))})
                    pressed = True
                except RuntimeError as e:
                    pressed = False
                    check(who, "its play button can be pressed", False, str(e)[:300])
                if pressed:
                    time.sleep(8)
                    st = content(m, """const p=document.querySelector('input[aria-label="position in the song"]');
                        return {pos: p ? +p.value : null, pausing: !!document.querySelector('button[aria-label=pause]'),
                                said: (document.body.innerText.match(/cannot be played[^\\n]*|could not[^\\n]*/)||[''])[0]}""")
                    check(who, "it plays when play is pressed: the player offers pause, says no error",
                          bool(st.get("pausing")) and not st.get("said"), str(st))
                    check(who, "its position moves on while it plays", (st.get("pos") or 0) >= 2, str(st))
                    content(m, "document.querySelector('button[aria-label=pause]')?.click()")
        # **A selection, brought in the way that fits it** (the ant's chooser by a selection): the
        # page's own markup for a formula and a recording, as the selection carries it.
        if os.environ.get("FM_WIKI_CASES", "all") in ("all", "selection"):
            for what_case, page, css, how, want in [
                ("a formula on Pythagorean theorem, as LaTeX", "https://en.wikipedia.org/wiki/Pythagorean_theorem",
                 ".mw-parser-output .mwe-math-element", "latex", "formula"),
                ("Ode to Joy's recording, selected, as its sound", "https://en.wikipedia.org/wiki/Ode_to_Joy",
                 ".mw-parser-output audio", "mp3", "sound"),
            ]:
                close_tabs(m, "/f/media", "wikimedia.org", "moz-extension:", "wikipedia.org")
                new_tab(m, page)
                html = content(m, f"const e=document.querySelector({json.dumps(css)}); return e ? e.outerHTML : null")
                if not html:
                    check(who, f"{what_case}: the page has it", False, f"no {css}")
                    continue
                new_tab(m, f"moz-extension://{host}/launcher.html", 2)
                m.cmd("WebDriver:SetTimeouts", {"script": 60000})
                r = m.cmd("WebDriver:ExecuteAsyncScript", {"args": [html, how], "script": """
                    const [html, how, done] = arguments;
                    const b = window.browser || (window.wrappedJSObject || {}).browser;
                    b.runtime.sendMessage({ type: 'bring-selection', html, text: '', fresh: true, how })
                      .then((r) => done(JSON.stringify(r)), (e) => done(JSON.stringify({ ok: false, error: String(e) })));"""})
                got = json.loads(r["value"] if isinstance(r, dict) else r)
                check(who, f"{what_case}: brought in", bool(got.get("ok")), str(got)[:300])
                if want == "formula" and got.get("note"):
                    body = bc.post("/api/get", {"id": got["note"]}).get("body", "")
                    import re
                    tex = re.search(r"\$[^$\n]+\$", body)
                    check(who, f"{what_case}: the note holds it as LaTeX", bool(tex) and "displaystyle" not in body,
                          body[:200])
                if want == "sound":
                    check(who, f"{what_case}: it is being fetched into Music", "Music" in str(got.get("say", "")),
                          str(got)[:300])
                    found = None
                    for _ in range(120):
                        found = [n for n in bc.post("/api/music_library") if "Anthem" in json.dumps(n)]
                        if len(found) >= 2:  # one from the Save media case above, one from here
                            break
                        time.sleep(3)
                    check(who, f"{what_case}: a song note arrives in Music", bool(found) and len(found) >= (2 if os.environ.get("FM_WIKI_CASES", "all") == "all" else 1),
                          f"{len(found or [])} Anthem notes")

        # **Snip in a PDF** (Firefox's viewer admits no add-on script): the tab captured, the area
        # dragged on the add-on's own page, brought in as a picture.
        if os.environ.get("FM_WIKI_CASES", "all") in ("all", "selection", "pdf"):
            pdf = "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf"
            close_tabs(m, "/f/media", "wikimedia.org", "moz-extension:", "wikipedia.org")
            new_tab(m, pdf, 8)
            new_tab(m, f"moz-extension://{host}/launcher.html", 2)
            m.cmd("WebDriver:SetTimeouts", {"script": 30000})
            m.cmd("WebDriver:ExecuteAsyncScript", {"args": [pdf], "script": """
                const [pdf, done] = arguments;
                const b = window.browser || (window.wrappedJSObject || {}).browser;
                b.tabs.query({}).then((ts) => {
                  const t = ts.find((x) => x.url === pdf);
                  if (!t) return done('no tab');
                  b.runtime.sendMessage({ type: 'snip-tab', tab: t.id }).then(() => done('ok'), (e) => done(String(e)));
                });"""})
            time.sleep(4)
            shot = handles_where(m, "/shot.html")
            check(who, "a PDF: Snip opens its page", bool(shot), "no snip page")
            if shot:
                drawn = wait_for(m, "const i=document.getElementById('shot'); return i && i.naturalWidth > 0 && i.naturalWidth", 20)
                check(who, "a PDF: the snip page shows what the tab showed", bool(drawn), str(drawn))
                content(m, """
                    const st = document.getElementById('stage'), r = document.getElementById('shot').getBoundingClientRect();
                    const ev = (t, x, y) => st.dispatchEvent(new PointerEvent(t, { bubbles: true, clientX: r.left + x, clientY: r.top + y, pointerId: 1 }));
                    ev('pointerdown', 20, 20); ev('pointermove', 260, 140); ev('pointerup', 260, 140);
                    document.getElementById('bring').click();""")
                said = wait_for(m, "const t=document.getElementById('say')?.textContent||''; return /^(Into|Not brought)/.test(t) && t", 30)
                check(who, "a PDF: the area is brought into a note", str(said or "").startswith("Into"), str(said))

        # The article, kept whole: its pictures inside the copy.
        name, page = WIKI_PAGE
        page = os.environ.get("FM_WIKI_PAGE", page)
        close_tabs(m, "/f/media", "wikimedia.org", "moz-extension:")
        new_tab(m, page)
        # Its pictures are fetched and put inside the copy: allow two minutes, and say how long.
        m.s.settimeout(200)
        t0 = time.time()
        kept = ask_addon(m, host, page.split(".org")[1], "save-page", 180000)
        took = time.time() - t0
        m.s.settimeout(30)
        print(f"usability: [{who}] {name}: saved in {took:.0f} s", flush=True)
        check(who, f"{name}: saved within two minutes", took < 120, f"{took:.0f} s")
        note = bc.post("/api/get", {"id": kept["id"]}) if isinstance(kept, dict) and kept.get("ok") else None
        check(who, f"{name}: kept as a note", bool(note), f"the add-on said {kept!r}"[:300])
        if note:
            body = note.get("body", "")
            refs = [l.split("asset:")[1].split(")")[0] for l in body.splitlines() if "asset:" in l]
            copy = b""
            if refs:
                with urllib.request.urlopen(f"{SERVER}/api/blob/{refs[-1].replace('sha256-', 'sha256:')}", timeout=60) as r:
                    copy = r.read()
            pictures = copy.count(b"data:image/")
            check(who, f"{name}: its copy holds its pictures", pictures >= 3, f"{pictures} pictures inside, {len(copy)} bytes")
    finally:
        m.cmd("WebDriver:DeleteSession")
        bc.stop(ff)


def saved_page_reader(work: Path) -> None:
    who = "someone reading a saved page"
    html = b"<!doctype html><html><head><title>Ants</title></head><body><h1>Ants march on</h1><img src='data:image/png;base64,AAAA'></body></html>"
    req = urllib.request.Request(f"{SERVER}/api/ingest?name=ants.html&vault=", data=html, method="POST",
                                 headers={"Content-Type": "application/octet-stream"})
    asset = json.load(urllib.request.urlopen(req, timeout=30))
    ref = asset["assets"][0]
    url = f"{SERVER}/api/blob/{ref}?kind=view"
    with urllib.request.urlopen(url, timeout=30) as r:
        h = {k.lower(): v for k, v in r.headers.items()}
        body = r.read()
    check(who, "the copy is served as a page", h.get("content-type", "").startswith("text/html"), f"{h.get('content-type')}")
    check(who, "it is not a download", "content-disposition" not in h, f"{h.get('content-disposition')}")
    csp = h.get("content-security-policy", "")
    check(who, "nothing in it can run", "sandbox" in csp and "allow-scripts" not in csp and "script-src" not in csp, csp)
    check(who, "its pictures are allowed", "img-src data:" in csp, csp)
    check(who, "the bytes are the page's", body == html, f"{len(body)} bytes")


def two_page_pdf(pages: list[str]) -> bytes:
    """A small PDF with one line of text on each page, made here so the check needs no file."""
    objs = ["<< /Type /Catalog /Pages 2 0 R >>", None, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    kids = []
    for text in pages:
        stream = f"BT /F1 14 Tf 72 720 Td ({text}) Tj ET".encode()
        objs.append(f"<< /Length {len(stream)} >>\nstream\n{stream.decode()}\nendstream")
        content_no = len(objs)
        objs.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {content_no} 0 R "
                    "/Resources << /Font << /F1 3 0 R >> >> >>")
        kids.append(f"{len(objs)} 0 R")
    objs[1] = f"<< /Type /Pages /Kids [{' '.join(kids)}] /Count {len(kids)} >>"
    out = b"%PDF-1.4\n"
    offsets = []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n{o}\nendobj\n".encode()
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    out += "".join(f"{o:010d} 00000 n \n" for o in offsets).encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


def tell_addon(m, host: str, message: dict, wait_ms: int = 60000):
    """Send the add-on one message from its own page (as its bubble's buttons do); its answer."""
    new_tab(m, f"moz-extension://{host}/launcher.html", 2)
    m.cmd("WebDriver:SetTimeouts", {"script": wait_ms})
    r = m.cmd("WebDriver:ExecuteAsyncScript", {"args": [json.dumps(message)], "scriptTimeout": wait_ms, "script": """
        const [msg, done] = arguments;
        const b = window.browser || (window.wrappedJSObject || {}).browser;
        b.runtime.sendMessage(JSON.parse(msg)).then((r) => done(JSON.stringify(r ?? null)), (e) => done(JSON.stringify({ ok: false, error: String(e) })));"""})
    v = r.get("value") if isinstance(r, dict) else r
    try:
        return json.loads(v) or {}
    except (ValueError, TypeError):
        return {"ok": False, "error": str(v)}


def highlight_in_tab(m, host: str, page_part: str, text: str, wait_ms: int = 180000, before: str = ""):
    """Ask the add-on to highlight `text` in the tab showing `page_part`, as its menu's *Highlight in
    formicaria* does (a right-click Marionette cannot make). What the add-on answered. A first highlight
    keeps the page, which on a long page takes longer than the connection's own 30 s."""
    m.s.settimeout(wait_ms / 1000 + 20)
    try:
        return _highlight_in_tab(m, host, page_part, text, wait_ms, before)
    finally:
        m.s.settimeout(30)


def _highlight_in_tab(m, host: str, page_part: str, text: str, wait_ms: int, before: str):
    new_tab(m, f"moz-extension://{host}/launcher.html", 2)
    m.cmd("WebDriver:SetTimeouts", {"script": wait_ms})
    r = m.cmd("WebDriver:ExecuteAsyncScript", {"args": [page_part, text, before], "scriptTimeout": wait_ms, "script": """
        const [part, text, before, done] = arguments;
        const b = window.browser || (window.wrappedJSObject || {}).browser;
        b.tabs.query({}).then((ts) => {
          const t = ts.find((x) => (x.url || '').includes(part));
          if (!t) return done(JSON.stringify({ ok: false, error: 'no tab' }));
          b.runtime.sendMessage({ type: 'highlight-tab', tab: t.id, text, before }).then((r) => done(JSON.stringify(r ?? null)), (e) => done(JSON.stringify({ ok: false, error: String(e) })));
        });"""})
    v = r.get("value") if isinstance(r, dict) else r
    try:
        return json.loads(v) or {}
    except (ValueError, TypeError):
        return {"ok": False, "error": str(v)}


def reading_pdfs(ff: Path, work: Path) -> None:
    """**Highlight a PDF in formicaria's browser** (`decisions.md` 2026-11-29). A PDF of the vault, open
    in Firefox's viewer: *Highlight in formicaria* puts the words, with the page they are on, into the
    PDF's note (made for it); `((` then quotes them with that page; the quote's link opens the PDF on
    the page."""
    who = "a reader of PDFs"
    pdf = two_page_pdf(["Introduction to the colony.", "Leafcutter ants farm a fungus underground."])
    req = urllib.request.Request(f"{SERVER}/api/ingest?name=leafcutters.pdf&vault=", data=pdf, method="POST",
                                 headers={"Content-Type": "application/octet-stream"})
    asset = json.load(urllib.request.urlopen(req, timeout=60))
    h = asset["assets"][0].split(":", 1)[1]
    m = launch(ff, work / "profile-pdf-reader", f"{SERVER}/f/group/Library",
               'user_pref("browser.window.width", 1440);\nuser_pref("browser.window.height", 900);\n')
    try:
        time.sleep(5)
        host = chrome(m, f"return WebExtensionPolicy.getByID('{ADDON}')?.mozExtensionHostname")
        new_tab(m, f"{SERVER}/api/blob/asset%3Asha256-{h}?kind=view", 6)
        said = highlight_in_tab(m, host, f"sha256-{h}", "farm a fungus underground")
        check(who, "Highlight in a PDF answers with its page", bool(said.get("ok")) and said.get("page") == 2, str(said)[:300])
        note = bc.post("/api/get", {"id": said.get("note", "")}) or {}
        body = note.get("body", "")
        check(who, "the PDF's note is made, named after the file, tagged paper",
              note.get("title") == "Highlights: leafcutters.pdf" and "paper" in (note.get("tags") or []), str(note.get("title")))
        check(who, "the words are a line in it, with the page",
              f"- ==farm a fungus underground== — [p. 2](asset:sha256-{h}#page=2&search=farm%20a%20fungus%20underground&phrase=true)" in body, body[-300:])
        again = highlight_in_tab(m, host, f"sha256-{h}", "Introduction to the colony")
        check(who, "a second highlight goes into the same note, with its page",
              again.get("note") == said.get("note") and again.get("page") == 1, str(again)[:200])
        undone = tell_addon(m, host, {"type": "highlight-undo", "undoLine": again.get("undoLine")})
        body = (bc.post("/api/get", {"id": said.get("note", "")}) or {}).get("body", "")
        check(who, "Undo takes the PDF highlight's line out, and only it",
              bool(undone.get("ok")) and "Introduction to the colony" not in body and "farm a fungus underground" in body, f"{undone} {body[-200:]}")
        # The link opens the PDF on its page (Firefox's own viewer follows #page).
        close_tabs(m, f"sha256-{h}", "moz-extension:")
        new_tab(m, f"{SERVER}/api/blob/asset%3Asha256-{h}?kind=view#page=2&search=farm%20a%20fungus&phrase=true", 6)
        on = wait_for(m, "const a = (window.wrappedJSObject || window).PDFViewerApplication; return a && a.pdfViewer && a.pdfViewer.currentPageNumber", 15)
        check(who, "the quote's link opens the PDF on its page", on == 2, str(on))
        # `((` in a note quotes it, the page in its source line.
        close_tabs(m, f"sha256-{h}")
        made = bc.post("/api/create_notes", {"notes": [{"title": "Thesis notes", "body": "Fungus.\n", "props": {}}]})
        goto(m, f"{SERVER}/f/note/{made[0]['id']}", 5)
        content(m, "document.querySelector('.read p').click(); return true;", 800)
        def key(k: str) -> None:
            m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions": [
                {"type": "keyDown", "value": k}, {"type": "keyUp", "value": k}]}]})
            m.cmd("WebDriver:ReleaseActions")
        key("\ue010"); key("\ue007")
        for ch in "((fungus":
            key(ch)
        offered = wait_for(m, "const l = [...document.querySelectorAll('[role=listbox][aria-label=\"quote a highlight\"]')].find((e) => e.getBoundingClientRect().width > 0); return l ? l.textContent.slice(0, 160) : null", 8)
        check(who, "(( lists the PDF's highlight", bool(offered) and "farm a fungus underground" in (offered or ""), str(offered))
        key("\ue007"); time.sleep(1.2)
        key("\ue00c"); time.sleep(2)
        quoted = (bc.post("/api/get", {"id": made[0]["id"]}) or {}).get("body", "")
        check(who, "the quote names the page and links to it",
              "> farm a fungus underground" in quoted and ", p. 2](asset:sha256-" in quoted and "#page=2" in quoted, quoted[-240:])
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)



def reading_a_web_page(ff: Path, work: Path) -> None:
    """**Highlight on a web page in formicaria's browser** (`decisions.md` 2026-11-29): the first
    highlight keeps the page and marks the words in its copy; the next marks the same copy, not a new
    one; Undo takes the marks off."""
    who = "a reader of web pages"
    m = launch(ff, work / "profile-page-reader", f"{SERVER}/f/group/Library",
               'user_pref("browser.window.width", 1440);\nuser_pref("browser.window.height", 900);\n')
    def note_of(r: dict) -> dict:
        return (bc.post("/api/get", {"id": r["note"]}) or {}) if r.get("note") else {}
    try:
        time.sleep(5)
        host = chrome(m, f"return WebExtensionPolicy.getByID('{ADDON}')?.mozExtensionHostname")
        page = "https://example.com/"
        new_tab(m, page, 6)
        first = highlight_in_tab(m, host, "example.com", "documentation examples")
        check(who, "Highlight on a web page keeps it and marks the words", bool(first.get("ok")), str(first)[:300])
        kept = note_of(first)
        check(who, "the words are marked in the page's kept note", "==documentation examples==" in kept.get("body", ""), kept.get("body", "")[:300])
        second = highlight_in_tab(m, host, "example.com", "needing permission")
        kept2 = note_of(second)
        check(who, "a second highlight marks the same kept note, not a new copy",
              bool(second.get("note")) and second.get("note") == first.get("note") and "==needing permission==" in kept2.get("body", ""), str(second)[:200])
        undone = tell_addon(m, host, {"type": "highlight-undo", "undoHighlight": second.get("undoHighlight")})
        kept3 = note_of(first).get("body", "")
        check(who, "Undo takes that highlight's marks off, and only its",
              bool(undone.get("ok")) and "==needing permission==" not in kept3 and "needing permission" in kept3
              and "==documentation examples==" in kept3, f"{undone} {kept3[:300]}")
        # As a person does it: drag over the words, press formicaria's icon, then Highlight.
        close_tabs(m, "moz-extension:")
        sw = m.cmd("WebDriver:GetWindowHandles")
        sw = sw["value"] if isinstance(sw, dict) else sw
        for h in sw:
            m.cmd("WebDriver:SwitchToWindow", {"handle": h})
            if "example.com" in m.cmd("WebDriver:GetCurrentURL")["value"]:
                break
        box = content(m, """const p = [...document.querySelectorAll('p')].find((e) => e.textContent.includes('without'));
                            const t = p && [...p.childNodes].find((n) => n.nodeType === 3 && n.data.includes('without'));
                            if (!t) return null;
                            const r = document.createRange(); const at = t.data.indexOf('without');
                            r.setStart(t, at); r.setEnd(t, at + 'without'.length);
                            const a = r.getBoundingClientRect();
                            return [a.left + 1, a.top + a.height / 2, a.right - 1];""")
        check(who, "set up: the words to drag over are on the page", bool(box), str(box))
        if box:
            x0, y, x1 = int(box[0]), int(box[1]), int(box[2])
            m.cmd("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
                {"type": "pointerMove", "x": x0, "y": y}, {"type": "pointerDown", "button": 0},
                {"type": "pointerMove", "x": x1, "y": y, "duration": 300}, {"type": "pointerUp", "button": 0}]}]})
            m.cmd("WebDriver:ReleaseActions")
            time.sleep(1.2)
            chip = content(m, "const h = document.querySelector('formicaria-chip'); if (!h) return null; const r = h.getBoundingClientRect(); return [r.left, r.top, r.width, r.height];")
            check(who, "dragging over words shows formicaria's icon by them", bool(chip), str(chip))
            if chip:
                cx, cy = int(chip[0] + 14), int(chip[1] + 14)
                def click_at(x: int, y: int) -> None:
                    m.cmd("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
                        {"type": "pointerMove", "x": x, "y": y}, {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
                    m.cmd("WebDriver:ReleaseActions")
                click_at(cx, cy)
                time.sleep(0.8)
                # The chooser opens where the icon was; its first row is Highlight.
                click_at(int(chip[0] + 60), int(chip[1] + 6 + 16))
                body = ""
                for _ in range(30):
                    time.sleep(1)
                    body = note_of(first).get("body", "")
                    if "==without==" in body:
                        break
                check(who, "the icon's Highlight marks the dragged words in the kept note", "==without==" in body, body[:300])
                said = wait_for(m, "const h = document.querySelector('formicaria-bubble'); return h ? 'shown' : null", 6)
                check(who, "the bubble says what happened, on the page", said == "shown", str(said))
        # In the page's saved copy (opened from the kept note): the words marked in that same note.
        copy = re.search(r"asset:sha256-([0-9a-f]{64})", note_of(first).get("body", ""))
        check(who, "set up: the kept note links the page's copy", bool(copy))
        if copy:
            # Opened from the browser's side, not waited on: the copy is served sealed off (a sandbox),
            # and a navigation driven from here waits for a load it does not report.
            chrome(m, f"""gBrowser.addTab({json.dumps(SERVER + '/api/blob/asset%3Asha256-' + copy.group(1) + '?kind=view')},
                          {{ triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }}); return true;""")
            time.sleep(4)
            in_copy = highlight_in_tab(m, host, f"sha256-{copy.group(1)}", "This domain")
            kept4 = note_of(first).get("body", "")
            check(who, "Highlight in the saved copy marks the words in the page's note",
                  bool(in_copy.get("ok")) and in_copy.get("note") == first.get("note") and "==This domain==" in kept4,
                  f"{str(in_copy)[:200]} {kept4[:200]}")
        # A phrase the page has twice: the second one chosen, by the words before it.
        wiki = "https://en.wikipedia.org/wiki/Ant"
        new_tab(m, wiki, 8)
        pick = content(m, """const ps = [...document.querySelectorAll('#mw-content-text p')]
                                 .map((p) => p.innerText).filter((t) => t.length > 80);
                             const all = ps.join('\\n');
                             const ws = [...all.matchAll(/[A-Za-z]+/g)];
                             const seen = new Map();
                             for (let i = 0; i + 2 < ws.length; i++) {
                               const k = ws[i][0] + ' ' + ws[i + 1][0] + ' ' + ws[i + 2][0];
                               if (k.length < 14) continue;
                               if (seen.has(k)) return { text: k, before: all.slice(Math.max(0, ws[i].index - 200), ws[i].index) };
                               seen.set(k, i);
                             }
                             return null;""")
        check(who, "set up: the page has a phrase twice", bool(pick), str(pick))
        if pick:
            twice = highlight_in_tab(m, host, "wiki/Ant", pick["text"], before=pick["before"])
            body = (bc.post("/api/get", {"id": twice.get("note", "")}) or {}).get("body", "") if twice.get("note") else ""
            prose = re.sub(r"\]\([^)]*\)", "]", body)
            marks = [mm for mm in re.finditer(r"==(.+?)==", prose) if re.sub(r"[^A-Za-z]+", " ", mm.group(1)).strip() == pick["text"]]
            before_words = re.findall(r"[A-Za-z]+", pick["before"])[-3:]
            at = marks[0].start() if marks else -1
            ok = len(marks) == 1 and re.findall(r"[A-Za-z]+", prose[:at])[-3:] == before_words
            check(who, "of a phrase the page has twice, the one selected is marked", ok and bool(twice.get("ok")),
                  f"{pick['text']!r} marks={len(marks)} before={before_words} got={re.findall(r'[A-Za-z]+', prose[:at])[-3:] if at >= 0 else None} {str(twice)[:160]}")
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)


def researcher(ff: Path, work: Path) -> None:
    """**A researcher: read, highlight, write, go back, recall** (`decisions.md` 2026-11-29). In a note
    being read, a selection offers Highlight, which marks the words in its text; `((` in another note
    lists the highlight and Enter quotes it with a link to its place; that link opens the note at
    the words, marked; ⋯ → Recall covers the highlight, a tap shows it, and Good sets the next review.
    Then the same at a phone's width, with the layout guard on Recall's bar."""
    who = "a researcher"
    made = bc.post("/api/create_notes", {"notes": [
        {"title": "Field notes on leafcutters",
         "body": "Leafcutter ants farm a fungus underground. The queen stays below while workers carry leaves home.\n",
         "props": {}},
        {"title": "Literature review", "body": "Start.\n", "props": {}}]})
    src, rev = made[0]["id"], made[1]["id"]
    m = launch(ff, work / "profile-researcher", f"{SERVER}/f/note/{src}",
               'user_pref("browser.window.width", 1440);\nuser_pref("browser.window.height", 900);\n')
    def key(*keys: str) -> None:
        down = [{"type": "keyDown", "value": k} for k in keys]
        up = [{"type": "keyUp", "value": k} for k in reversed(keys)]
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions": down + up}]})
        m.cmd("WebDriver:ReleaseActions")
    try:
        time.sleep(6)
        # Select words in the read view; Highlight appears beside formicaria's icon.
        content(m, """const p = document.querySelector('.read p'); const t = p.firstChild;
                      const at = t.data.indexOf('carry leaves home');
                      const r = document.createRange(); r.setStart(t, at); r.setEnd(t, at + 'carry leaves home'.length);
                      getSelection().removeAllRanges(); getSelection().addRange(r);
                      document.dispatchEvent(new Event('selectionchange')); return true;""")
        shown = wait_for(m, "const b = document.querySelector('button.fm-bring.mark'); return b && b.getBoundingClientRect().width > 0 ? b.textContent.trim() : null", 6)
        check(who, "a selection in a note offers Highlight", shown == "Highlight", str(shown))
        layout(m, who, "a note with words selected")
        content(m, "document.querySelector('button.fm-bring.mark').click(); return true;", 300)
        said = wait_for(m, "const s = [...document.querySelectorAll('[role=status]')].find((e) => e.textContent.includes('Highlighted')); return s ? s.textContent : null", 6)
        check(who, "Highlight says so, with Undo", bool(said) and "Undo" in (said or ""), str(said))
        time.sleep(1.5)
        body = (bc.post("/api/get", {"id": src}) or {}).get("body", "")
        check(who, "the words are marked in the note's own text", "==carry leaves home==" in body, body[:160])
        drawn = wait_for(m, "const k = document.querySelector('.read mark'); return k ? k.textContent : null", 6)
        check(who, "the highlight is drawn in the note", drawn == "carry leaves home", str(drawn))
        # `((` in another note lists it; Enter quotes it with a link back.
        goto(m, f"{SERVER}/f/note/{rev}", 5)
        content(m, "document.querySelector('.read p').click(); return true;", 800)
        key("")  # End
        key("")  # Enter: a new line
        for ch in "((leaves":
            key(ch)
        offered = wait_for(m, "const l = [...document.querySelectorAll('[role=listbox][aria-label=\"quote a highlight\"]')].find((e) => e.getBoundingClientRect().width > 0); return l ? l.textContent.slice(0, 120) : null", 8)
        check(who, "typing (( lists the highlight", bool(offered) and "carry leaves home" in (offered or ""), str(offered))
        layout(m, who, "the (( list open")
        key(""); time.sleep(1.2)  # Enter: the quote goes in
        key(""); time.sleep(2)    # Escape: out of the editor, saved
        body = (bc.post("/api/get", {"id": rev}) or {}).get("body", "")
        check(who, "Enter puts in the quote with a link to its place",
              "> carry leaves home" in body and f"(note:{src}#:~:text=carry%20leaves%20home)" in body, body[-200:])
        # The source line opens the note at the words, marked a moment.
        content(m, "const c = document.querySelector('.read .note-chip[data-place]'); if (c) c.click(); return !!c;", 500)
        arrived = wait_for(m, f"""const v = [...document.querySelectorAll('.read[data-note-id="{src}"]')][0];
                                 return v && CSS.highlights && CSS.highlights.has('fm-arrive') ? 'marked' : null""", 8)
        check(who, "the source line opens the note at the words, marked", arrived == "marked",
              f"{arrived} (at {content(m, 'return location.pathname')}, want {src}; chips {content(m, 'return document.querySelectorAll(\'.note-chip[data-place]\').length')})")
        # Recall: the highlight covered, a tap shows it, Good sets the next review.
        goto(m, f"{SERVER}/f/note/{src}", 5)
        content(m, "document.querySelector('button[aria-label=\"note options\"]').click(); return true;", 700)
        content(m, "const b = [...document.querySelectorAll('button.opt')].find((x) => x.textContent.trim() === 'Recall'); if (b) b.click(); return !!b;", 700)
        hidden = wait_for(m, "const s = document.querySelector('.recall-bar .recall-say'); return s ? s.textContent.trim() : null", 6)
        check(who, "⋯ → Recall covers the highlight", hidden == "1 of 1 hidden", str(hidden))
        covered = content(m, "const k = document.querySelector('.read.recall mark'); return k ? getComputedStyle(k).color : null")
        check(who, "a covered highlight's words cannot be read", covered in ("rgba(0, 0, 0, 0)", "transparent"), str(covered))
        layout(m, who, "Recall")
        content(m, "document.querySelector('.read.recall mark').click(); return true;", 500)
        after = content(m, "return document.querySelector('.recall-bar .recall-say')?.textContent.trim()")
        check(who, "a tap shows it, and opens no editor",
              after == "0 of 1 hidden" and not content(m, "return !!document.querySelector('[aria-label=\"note body (Markdown)\"]')"), str(after))
        content(m, "[...document.querySelectorAll('.recall-bar button')].find((b) => b.textContent.trim() === 'Done').click(); return true;", 400)
        good = wait_for(m, "const b = [...document.querySelectorAll('.recall-bar button')].find((x) => x.textContent.trim() === 'Good'); if (b) b.click(); return !!b;", 6)
        said = wait_for(m, "const n = document.querySelector('.note-notice, .err'); return n ? n.textContent.trim() : null", 8)
        props = (bc.post("/api/get", {"id": src}) or {}).get("props", {})
        check(who, "Good sets when the note comes back", bool(good) and bool(props.get("review")) and str(props.get("review_gap")) == "3",
              f"pressed {good}; said {said}; props {str(props)[:160]}")
        check(who, "it says when", "Back for review on" in (said or ""), f"{said} (at {content(m, 'return location.pathname')})")
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)
    # At a phone's width: Recall's bar on the screen and uncovered.
    m = launch(ff, work / "profile-researcher-narrow", f"{SERVER}/f/note/{src}",
               'user_pref("browser.window.width", 400);\nuser_pref("browser.window.height", 800);\n')
    try:
        time.sleep(6)
        content(m, "document.querySelector('button[aria-label=\"note options\"]').click(); return true;", 700)
        content(m, "const b = [...document.querySelectorAll('button.opt')].find((x) => x.textContent.trim() === 'Recall'); if (b) b.click(); return !!b;", 900)
        bar = wait_for(m, "const b = document.querySelector('.recall-bar'); return b ? b.getBoundingClientRect().width : null", 6)
        check(who, "Recall's bar is there at a phone's width", bool(bar), str(bar))
        layout(m, who, "Recall at a phone's width")
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the browser still open (narrow)", False, repr(e)[:200])
    bc.stop(ff)


BESIDE_STATE = """
const gb = gBrowser, t = gb.selectedTab;
const at = (b) => b ? b.currentURI.spec : null;
const box = document.getElementById('tabbrowser-tabbox');
const page = document.getElementById('formicaria-panel-browser');
const b = document.getElementById('formicaria-beside');
const r = (el) => { if (!el) return null; const q = el.getBoundingClientRect(); return [q.left, q.top, q.width, q.height].map(Math.round); };
return { at: at(t.linkedBrowser), tabs: gb.tabs.length, split: !!t.splitview,
         panel: box.hasAttribute('formicaria-beside') ? at(page) : null, active: !!page && page.docShellIsActive,
         side: box.getAttribute('formicaria-side'), panelBox: r(document.getElementById('formicaria-panel')),
         pagesBox: r(document.getElementById('tabbrowser-tabpanels')), edge: r(document.getElementById('formicaria-panel-divider')),
         title: page?.contentTitle ?? '',
         focused: document.activeElement === page,
         pressed: !!b && b.hasAttribute('checked'), button: !!b && b.checkVisibility(),
         addressRow: document.getElementById('nav-bar').getBoundingClientRect().height > 0 };
"""


def in_panel(m, script: str, secs: int = 10):
    """Run `script` in the panel's own page, which is no tab (the driver lists tabs only)."""
    m.cmd("Marionette:SetContext", {"value": "chrome"})
    try:
        m.cmd("WebDriver:SetTimeouts", {"script": secs * 1000})
        r = m.cmd("WebDriver:ExecuteAsyncScript", {"args": [script], "scriptTimeout": secs * 1000, "script": """
            const [script, done] = arguments;
            const mm = document.getElementById('formicaria-panel-browser').messageManager;
            const name = 'fm-check-' + Math.random();
            mm.addMessageListener(name, function got(x) { mm.removeMessageListener(name, got); done(x.data); });
            mm.loadFrameScript('data:application/javascript;charset=utf-8,' + encodeURIComponent(
              // A sandbox of the page's own rights: the page's policy refuses `eval`.
              `{ let v; try { const s = new Cu.Sandbox(content, { sandboxPrototype: content, wantXrays: false });
                   v = Cu.evalInSandbox(${JSON.stringify('(function () {' + script + '})()')}, s); }
                 catch (e) { v = 'error: ' + e; } sendAsyncMessage(${JSON.stringify(name)}, v === undefined ? null : v); }`), false);"""})
        return r.get("value") if isinstance(r, dict) else r
    except RuntimeError as e:
        return f"no answer: {e}"[:200]
    finally:
        m.cmd("Marionette:SetContext", {"value": "content"})


def note_beside_a_page(ff: Path, work: Path) -> None:
    """**A note beside the pages, in one press, that stays while the tabs change** (the owner,
    2026-12-07: *"easy to open and close by the side of a webpage"*; 2026-12-18: *"it stays 'attached'
    to its tab … I have multiple webpages open and all can help me with the note"*). ◫ in the tab row
    (or Alt+Shift+B) opens a panel of the window: a note found there opens there, stays as it is from
    tab to tab (never loaded again), every tab alike (the owner, 2026-12-21: *"switch between them while
    still maintaining notes or other view fixed on my preferred location"*: a PDF of the vault, Home and
    a note's tab too), goes on any side of the page, takes what is brought in, and comes back at the next
    start."""
    import http.server
    import threading
    who = "someone reading papers with a note beside them"
    made = bc.post("/api/create_notes", {"vault": "", "notes": [
        {"body": "# Papers to read this week\n\n- [ ] the trail paper"},
        {"title": "Trail pheromones", "body": "What the paper says about trails."},
        {"title": "Nest building", "body": "Looked at in a tab of its own."},
    ]})
    ids = [n["id"] for n in made] if isinstance(made, list) else []
    check(who, "set up: the notes are made", len(ids) == 3, str(made)[:200])
    if len(ids) != 3:
        return
    listed, other, apart = ids
    page = b"<!doctype html><title>A paper on trails</title><h1>A paper on trails</h1><p>Ants lay trails.</p>"

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(page)))
            self.end_headers()
            self.wfile.write(page)

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", DL_PORT + 1), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    paper = f"http://localhost:{DL_PORT + 1}/paper.html"
    second = f"{paper}?second"
    m = launch(ff, work / "profile-beside", f"{SERVER}/f/home")

    def state() -> dict:
        return chrome(m, BESIDE_STATE) or {}

    def alt_shift_b() -> dict:
        """The window's Alt+Shift+B, as its key fires it (keys sent to a page do not pass the window's
        shortcuts under remote control); what it is bound to is checked with it."""
        return chrome(m, """const k = document.getElementById('key_formicaria_beside');
                            if (!k) return { key: false };
                            const was = { key: true, modifiers: k.getAttribute('modifiers'), letter: k.getAttribute('key') };
                            k.doCommand(); return was;""") or {}

    def until(pred, secs: int = 15) -> dict:
        s = {}
        for _ in range(secs * 4):
            s = state()
            if pred(s):
                return s
            time.sleep(0.25)
        return s

    def to_tab(part: str) -> dict:
        """The tab at `part`, put in front as a click on it does."""
        chrome(m, f"gBrowser.selectedTab = gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec.includes({json.dumps(part)})); return 1;")
        return until(lambda s: part in s.get("at", ""))

    def picture(name: str) -> None:
        m.cmd("Marionette:SetContext", {"value": "chrome"})
        try:
            (bc.CACHE / name).write_bytes(base64.b64decode(m.cmd("WebDriver:TakeScreenshot", {"full": False})["value"]))
        finally:
            m.cmd("Marionette:SetContext", {"value": "content"})

    def holds(s: dict, note: str) -> bool:
        return f"/f/note/{note}" in (s.get("panel") or "")

    def kept() -> bool:
        return in_panel(m, "return window.fmStay === 1;") is True

    def put_on(side: str) -> dict:
        """The side chosen in the panel's menu, as a person picks it."""
        click_in_window(m, "#formicaria-panel-side")
        until(lambda _: chrome(m, "return document.getElementById('formicaria-panel-sides').state === 'open'"), 5)
        chrome(m, f"""const menu = document.getElementById('formicaria-panel-sides');
                      menu.activateItem(menu.querySelector('[value="{side}"]')); return 1;""")
        return until(lambda s: s.get("side") == side, 5)

    try:
        new_tab(m, second, 1)
        new_tab(m, paper, 1)
        to_tab("paper.html")
        chrome(m, f"gBrowser.selectedTab = gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec === {json.dumps(paper)}); return 1;")
        alone = until(lambda s: s.get("at") == paper)
        n = alone.get("tabs")
        check(who, "◫ is in the tab row, not pressed, on a web page",
              alone.get("button") is True and alone.get("pressed") is False and alone.get("panel") is None, str(alone))
        # One press: the one box, next to the page, and no tab more.
        said = click_in_window(m, "#formicaria-beside")
        s = until(lambda s: "/f/new" in (s.get("panel") or ""))
        pb, gb = s.get("panelBox") or [0] * 4, s.get("pagesBox") or [0] * 4
        check(who, "one press puts formicaria beside the page, with no tab of its own",
              said == "pressed" and "/f/new" in (s.get("panel") or "") and s.get("at") == paper and s.get("tabs") == n
              and pb[0] >= gb[0] + gb[2] and pb[2] > 250 and gb[2] > 250, f"{said} {s}")
        check(who, "◫ shows pressed while it is open", s.get("pressed") is True, str(s))
        focus = None
        for _ in range(40):
            focus = in_panel(m, "const a = document.activeElement; return document.hasFocus() && a ? a.getAttribute('aria-label') : null;")
            if focus == "a note, a web address or a search":
                break
            time.sleep(0.25)
        check(who, "its one box has the keyboard", focus == "a note, a web address or a search", f"{focus} {state()}")
        # Words, Enter, and the note opens in the panel.
        in_panel(m, """const i = document.querySelector('input[aria-label="a note, a web address or a search"]');
                       i.value = 'papers to read'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1;""")
        for _ in range(40):
            if in_panel(m, "return !!document.querySelector('[aria-label=\"search results\"]')?.textContent.includes('Papers to read this week');") is True:
                break
            time.sleep(0.25)
        in_panel(m, """document.querySelector('input[aria-label="a note, a web address or a search"]')
                         .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return 1;""")
        s = until(lambda s: holds(s, listed) and "Papers" in s.get("title", ""))
        check(who, "a note found there opens there, beside the page", holds(s, listed) and s.get("at") == paper and s.get("tabs") == n, str(s))
        check(who, "with the note clicked into, the page keeps its address row", s.get("addressRow") is True and s.get("focused") is True, str(s))
        # **The point of it**: another tab, and the note is still there, as it was.
        in_panel(m, "window.fmStay = 1; return 1;")
        s = to_tab("?second")
        check(who, "another web tab chosen: the note is still beside it, not loaded again",
              s.get("at") == second and holds(s, listed) and kept(), str(s))
        picture("note-beside.png")
        # Any side, and the page in it never loads again.
        for side in ("left", "bottom", "top", "right"):
            s = put_on(side)
            (px, py, pw, ph), (gx, gy, gw, gh) = s.get("panelBox") or [0] * 4, s.get("pagesBox") or [0] * 4
            right = {"left": px + pw <= gx, "right": px >= gx + gw, "top": py + ph <= gy, "bottom": py >= gy + gh}[side]
            time.sleep(0.5)
            picture(f"note-beside-{side}.png")
            check(who, f"it goes {side} of the page, whole, and is not loaded again",
                  right and min(pw, gw) > 250 and min(ph, gh) > 120 and kept(), str(s))
            extra = in_panel(m, "return [...document.querySelectorAll('.rail, .close-note')].filter((e) => e.checkVisibility()).map((e) => e.className).join();")
            check(who, f"{side}: it holds the note alone, no list of places and no second ✕", extra == "", str(extra))
        # Its edge, dragged.
        before = state()
        ex, ey, ew, eh = before["edge"]
        m.cmd("Marionette:SetContext", {"value": "chrome"})
        try:
            drag(m, (ex + ew // 2, ey + eh // 2), (ex + ew // 2 + 120, ey + eh // 2))
        finally:
            m.cmd("Marionette:SetContext", {"value": "content"})
        s = until(lambda s: abs(s["panelBox"][2] - (before["panelBox"][2] - 120)) < 12, 5)
        check(who, "its edge drags, and the size is kept",
              abs(s["panelBox"][2] - (before["panelBox"][2] - 120)) < 12
              and chrome(m, "return Services.prefs.getIntPref('formicaria.beside.width', 0)") == s["panelBox"][2], f"{before} → {s}")
        # **Every tab alike**: formicaria's own (Home, a note's tab, a PDF of the vault), then the web's.
        req = urllib.request.Request(f"{SERVER}/api/ingest?name=trails.pdf&vault=", method="POST",
                                     data=two_page_pdf(["A paper kept in the vault.", "Its second page."]),
                                     headers={"Content-Type": "application/octet-stream"})
        h = json.load(urllib.request.urlopen(req, timeout=60))["assets"][0].split(":", 1)[1]
        kinds = (("/f/home", "Home"), (f"/f/note/{apart}", "a note's own tab"), (f"sha256-{h}", "a PDF of the vault"))
        for part, _ in kinds[1:]:
            url = f"{SERVER}/f/note/{apart}" if part.startswith("/f/") else f"{SERVER}/api/blob/asset%3Asha256-{h}?kind=view"
            chrome(m, f"gBrowser.addTab({json.dumps(url)}, {{ triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }}); return 1;")
        time.sleep(3)
        for part, what in (*kinds, ("?second", "a web page")):
            to_tab(part)
            time.sleep(0.5)
            s = state()
            check(who, f"{what} in front: the note is still beside it, not loaded again",
                  part in s.get("at", "") and holds(s, listed) and s.get("active") is True and s.get("pressed") is True
                  and (s.get("panelBox") or [0, 0, 0])[2] > 250 and kept(), str(s))
        opened = json.dumps([part for part, _ in kinds[1:]])
        chrome(m, f"for (const t of gBrowser.tabs.filter((t) => {opened}.some((p) => t.linkedBrowser.currentURI.spec.includes(p)))) gBrowser.removeTab(t); return 1;")
        s = until(lambda s: s.get("tabs") == n)
        check(who, "set back: the tabs opened for it closed", s.get("tabs") == n, str(s))
        # What it opens: a note stays in it, a web page gets a tab.
        in_panel(m, f"window.open('{SERVER}/f/note/{other}', '_blank', 'noopener'); return 1;")
        s = until(lambda s: holds(s, other) and s.get("tabs") == n)
        check(who, "a note opened from it stays in it, no new tab, the same page in front",
              holds(s, other) and s.get("tabs") == n and s.get("at") == second, f"{n} {s}")
        in_panel(m, f"window.open('{paper}?third', '_blank', 'noopener'); return 1;")
        s = until(lambda s: "?third" in s.get("at", ""))
        check(who, "a web page opened from it gets a tab, and it stays beside",
              "?third" in s.get("at", "") and s.get("tabs") == n + 1 and holds(s, other), f"{n} {s}")
        chrome(m, "gBrowser.removeTab(gBrowser.selectedTab); return 1;")
        # Bring in goes to its note, though another note's tab was looked at since.
        chrome(m, f"gBrowser.selectedTab = gBrowser.addTab('{SERVER}/f/note/{apart}', {{ triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }}); return 1;")
        until(lambda _: "Nest building" in (chrome(m, "return gBrowser.selectedTab.label") or ""))
        to_tab("?second")
        until(lambda s: holds(s, other) and "Trail" in s.get("title", ""))
        host = chrome(m, f"return WebExtensionPolicy.getByID('{ADDON}')?.mozExtensionHostname")
        got = tell_addon(m, host, {"type": "snip-info"})
        check(who, "Bring in goes into the note beside, named as the target", got.get("front") == "Trail pheromones", str(got)[:200])
        chrome(m, "gBrowser.removeTab(gBrowser.selectedTab); return 1;")
        n2 = to_tab("?second").get("tabs")
        # Typed, and closed at once: kept. The same gesture closes it; again, and it is where it was.
        in_panel(m, "[...document.querySelectorAll('p')].find((p) => p.textContent.includes('What the paper says'))?.click(); return 1;")
        for _ in range(40):
            if in_panel(m, "return !!document.querySelector('.cm-content');") is True:
                break
            time.sleep(0.25)
        typed = in_panel(m, "document.querySelector('.cm-content').focus(); return document.execCommand('insertText', false, 'Typed last. ');")
        bound = alt_shift_b()
        s = until(lambda s: s.get("panel") is None)
        check(who, "Alt+Shift+B closes it; the page fills the window again",
              bound.get("modifiers") == "alt,shift" and bound.get("letter") == "B" and s.get("panel") is None
              and s.get("at") == second and s.get("tabs") == n2 and s.get("pressed") is False
              and s["panelBox"][2] == 0 and s["edge"][2] == 0, f"{bound} {s}")
        body = ""
        for _ in range(40):
            body = json.dumps(bc.post("/api/get", {"id": other}))
            if "Typed last." in body:
                break
            time.sleep(0.25)
        check(who, "what was typed just before closing is in the note", typed is True and "Typed last." in body, f"{typed} {body[:300]}")
        click_in_window(m, "#formicaria-beside")
        s = until(lambda s: holds(s, other))
        check(who, "◫ opens it again where it was", holds(s, other) and s.get("pressed") is True, str(s))
        # Two pages the person put side by side themselves: both kept, the note beside them.
        chrome(m, f"""const gb = gBrowser, a = gb.selectedTab, b = gb.tabs.find((t) => t.linkedBrowser.currentURI.spec === {json.dumps(paper)});
                      gb.addTabSplitView([a, b]); gb.selectedTab = a; return 1;""")
        s = until(lambda s: s.get("split"))
        check(who, "two web pages in Firefox's split view, the note beside both",
              s.get("split") is True and holds(s, other) and s.get("tabs") == n2, str(s))
        # **At the next start**: a window brought back by the session has its panel back; one left by the
        # release before, with the note in a split view's half, has it in the panel.
        for what, make in (
            ("a window brought back by the session has its note beside again",
             f"w.gBrowser.selectedTab.linkedBrowser.fixupAndLoadURIString({json.dumps(paper)}, o); await wait(1500); w.formicariaBeside(); await wait(1500);"
             f"w.document.getElementById('formicaria-panel-browser').fixupAndLoadURIString('{SERVER}/f/note/{other}?side', o); await wait(2500);"),
            ("a split view the release before left becomes the note beside",
             f"const a = w.gBrowser.addTab({json.dumps(paper)}, o), b = w.gBrowser.addTab('{SERVER}/f/note/{other}', o); await wait(2500);"
             "w.SessionStore.setCustomTabValue(b, 'formicaria-side', '1'); w.gBrowser.addTabSplitView([a, b]); w.gBrowser.selectedTab = b; await wait(1000);"),
        ):
            m.cmd("Marionette:SetContext", {"value": "chrome"})
            try:
                m.cmd("WebDriver:SetTimeouts", {"script": 60000})
                r = m.cmd("WebDriver:ExecuteAsyncScript", {"args": [], "scriptTimeout": 60000, "script": """
                    const done = arguments[arguments.length - 1];
                    (async () => {
                      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
                      const o = { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() };
                      let w = window.OpenBrowserWindow();
                      await new Promise((r) => w.addEventListener('load', r, { once: true }));
                      await wait(3000);
                      %s
                      const { TabStateFlusher } = ChromeUtils.importESModule('resource:///modules/sessionstore/TabStateFlusher.sys.mjs');
                      await TabStateFlusher.flushWindow(w);
                      const closed = new Promise((r) => Services.obs.addObserver(function f() { Services.obs.removeObserver(f, 'sessionstore-closed-objects-changed'); r(); }, 'sessionstore-closed-objects-changed'));
                      w.close(); await closed;
                      w = SessionStore.undoCloseWindow(0);
                      let out = {};
                      for (let i = 0; i < 60; i++) {
                        await wait(250);
                        const p = w.document.getElementById('formicaria-panel-browser');
                        out = { panel: p?.currentURI?.spec ?? null, shown: !!w.document.getElementById('tabbrowser-tabbox')?.hasAttribute('formicaria-beside'),
                                tabs: w.gBrowser?.tabs.map((t) => t.linkedBrowser.currentURI.spec), split: !!w.gBrowser?.selectedTab.splitview };
                        if (out.shown && out.panel?.includes('/f/note/') && !out.split) break;
                      }
                      w.close();
                      return out;
                    })().then(done, (e) => done({ error: String(e) }));""" % make})
            finally:
                m.cmd("Marionette:SetContext", {"value": "content"})
            r = (r.get("value") if isinstance(r, dict) and "value" in r else r) or {}
            check(who, what, f"/f/note/{other}" in (r.get("panel") or "") and r.get("shown") is True and r.get("split") is False
                  and not any(f"/f/note/{other}" in t for t in r.get("tabs") or []), str(r))
        errors = chrome(m, "return Services.console.getMessageArray().map(String).filter((x) => /formicaria\\.cfg/.test(x) && /rror/.test(x) && !/Install failed|Content-Security-Policy/.test(x)).slice(0, 5)")
        check(who, "the browser's script raised nothing on the way", not errors, str(errors)[:600])
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the walk ran to its end", False, f"{repr(e)[:300]} {traceback.format_exc()[-300:]}")
    finally:
        srv.shutdown()
    bc.stop(ff)


MIDDLE = """
  const p = document.querySelector('.page, main') || document.body, r = p.getBoundingClientRect();
  for (const dy of [0, 12, -12, 24, -24, 40, -40, 56, -56, 72, -72]) {
    const e = document.elementFromPoint(r.left + r.width / 2, innerHeight / 2 + dy);
    const m = /Paragraph (\\d+)\\b/.exec(e?.closest('p, li, .cm-line')?.textContent ?? '');
    if (m) return +m[1];
  }
  return null;
"""


def note_kept_in_place(ff: Path, work: Path) -> None:
    """**A note's tab comes back where it was left** (the owner, 2026-12-18: *"I go to another webpage
    and then return to the tab with the note, the note is not at the location I left it but restarts
    from top"*). A long note, left for a web page and come back to, in each way that can lose the
    place: only reading; writing in it; the tab unloaded meanwhile, as Firefox does when memory is
    short; the note changed meanwhile; the page loaded again."""
    who = "someone going between a long note and a web page"
    text = "\n\n".join(f"Paragraph {i} of the long note, with enough words in it to be read as a line of its own." for i in range(1, 201))
    made = bc.post("/api/create_notes", {"vault": "", "notes": [{"title": "A long note", "body": text}]})
    note = made[0]["id"]
    m = launch(ff, work / "profile-place", f"{SERVER}/f/note/{note}")

    def middle(secs: int = 12):
        return wait_for(m, MIDDLE, secs)

    def scroll_to(n: int):
        """Scrolled as a wheel does: whatever box scrolls is moved, until paragraph `n` is in the middle."""
        for _ in range(60):
            at = middle(3)
            if at is None or abs(at - n) <= 1:
                return at
            content(m, f"""let e = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
                while (e && !(e.scrollHeight > e.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(e).overflowY))) e = e.parentElement;
                (e ?? document.scrollingElement).scrollTop += {max(-400, min(400, (n - at) * 30))}; return 1;""")
            time.sleep(0.08)
        return middle(1)

    def away_and_back(during: str = ""):
        """To the web tab, `during` there, and back to the note's."""
        chrome(m, "gBrowser.selectedTab = gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec.startsWith('about:license')); return 1;")
        time.sleep(1.5)
        if during:
            chrome(m, f"const note = gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec.includes('{note}')); {during}")
            time.sleep(1.5)
        chrome(m, f"gBrowser.selectedTab = gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec.includes('{note}')); return 1;")
        for _ in range(40):
            h = handles_where(m, note)
            if h and wait_for(m, "return /Paragraph \\d+/.test(document.querySelector('main')?.textContent ?? '');", 1):
                break
        time.sleep(1.5)
        return middle()

    def near(a, b) -> bool:
        return a is not None and b is not None and abs(a - b) <= 4

    try:
        chrome(m, "gBrowser.addTab('about:license', { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }); return 1;")
        handles_where(m, note)
        check(who, "the long note is there", middle(20) is not None)
        left = scroll_to(80)
        back = away_and_back()
        check(who, "reading, then a web page: back where it was", near(left, back), f"left at {left}, back at {back}")
        left = scroll_to(90)
        back = away_and_back("gBrowser.discardBrowser(note, true); return !note.linkedPanel;")
        check(who, "the tab unloaded for memory meanwhile: back where it was", near(left, back), f"left at {left}, back at {back}")
        left = scroll_to(100)
        m.cmd("WebDriver:Refresh")
        time.sleep(3)
        back = middle()
        check(who, "loaded again: back where it was", near(left, back), f"left at {left}, back at {back}")
        left = scroll_to(110)
        chrome(m, "gBrowser.selectedTab = gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec.startsWith('about:license')); return 1;")
        bc.post("/api/put", {"to": {"note": note}, "md": "Brought in at the end."})
        back = away_and_back()
        check(who, "something brought into it meanwhile: back where it was", near(left, back), f"left at {left}, back at {back}")
        # Writing: a click puts the editor there, scrolled on, then away.
        left = scroll_to(60)
        spot = content(m, "const p = [...document.querySelectorAll('main p')].find((p) => p.textContent.startsWith('Paragraph 60 ')).getBoundingClientRect(); return [p.left + 60, p.top + p.height / 2];")
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
            {"type": "pointerMove", "duration": 0, "origin": "viewport", "x": int(spot[0]), "y": int(spot[1])},
            {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
        m.cmd("WebDriver:ReleaseActions", {})
        check(who, "a click on the text opens the editor", bool(wait_for(m, "return !!document.querySelector('.cm-content')")))
        time.sleep(2)
        left = scroll_to(70)
        back = away_and_back()
        check(who, "writing, then a web page: back where it was", near(left, back), f"left at {left}, back at {back}, editor {content(m, 'return !!document.querySelector(`.cm-content`)')}")
        left = scroll_to(140)
        back = away_and_back("gBrowser.discardBrowser(note, true); return 1;")
        check(who, "writing, the tab unloaded meanwhile: back where it was", near(left, back), f"left at {left}, back at {back}")
        # Words typed into the very line it is found by, and the tab unloaded at once.
        left = scroll_to(120)
        spot = content(m, "const p = [...document.querySelectorAll('main p')].find((p) => p.textContent.startsWith('Paragraph 120 ')).getBoundingClientRect(); return [p.left + 30, p.top + p.height / 2];")
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
            {"type": "pointerMove", "duration": 0, "origin": "viewport", "x": int(spot[0]), "y": int(spot[1])},
            {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
        m.cmd("WebDriver:ReleaseActions", {})
        wait_for(m, "return !!document.querySelector('.cm-content')")
        time.sleep(2)
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "k", "actions": [a for c in "new words " for a in ({"type": "keyDown", "value": c}, {"type": "keyUp", "value": c})]}]})
        back = away_and_back("gBrowser.discardBrowser(note, true); return 1;")
        check(who, "typed in the very line, and the tab unloaded: back at it, the words there", near(left, back) and "new words" in str(bc.post("/api/get", {"id": note}).get("body", "")), f"left at {left}, back at {back}")
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the walk ran to its end", False, f"{repr(e)[:300]} {traceback.format_exc()[-300:]}")
    bc.stop(ff)


PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="


def board_scene(words: str, extra: int = 0) -> str:
    """A board as Excalidraw keeps it: a box, words in the hand-drawn letters, an arrow, a photo, a link."""
    base = {"angle": 0, "strokeColor": "#1e1e1e", "backgroundColor": "transparent", "fillStyle": "solid", "strokeWidth": 2,
            "strokeStyle": "solid", "roughness": 1, "opacity": 100, "groupIds": [], "frameId": None, "roundness": None, "seed": 7,
            "version": 1, "versionNonce": 1, "isDeleted": False, "boundElements": None, "updated": 1, "link": None, "locked": False}
    els = [
        {**base, "id": "r1", "type": "rectangle", "x": 0, "y": 0, "width": 260, "height": 120, "backgroundColor": "#a5d8ff", "link": "https://example.org/away"},
        {**base, "id": "t1", "type": "text", "x": 30, "y": 40, "width": 200, "height": 35, "text": words, "originalText": words, "fontSize": 28,
         "fontFamily": 5, "textAlign": "left", "verticalAlign": "top", "containerId": None, "autoResize": True, "lineHeight": 1.25},
        {**base, "id": "a1", "type": "arrow", "x": 270, "y": 60, "width": 160, "height": 40, "points": [[0, 0], [160, 40]], "lastCommittedPoint": None,
         "startBinding": None, "endBinding": None, "startArrowhead": None, "endArrowhead": "arrow", "elbowed": False},
        {**base, "id": "i1", "type": "image", "x": 450, "y": 40, "width": 120, "height": 120, "fileId": "f1", "status": "saved", "scale": [1, 1], "crop": None},
        *[{**base, "id": f"e{i}", "type": "ellipse", "x": 100 * i, "y": 200, "width": 80, "height": 80, "backgroundColor": "#ffc9c9"} for i in range(extra)],
    ]
    return json.dumps({"type": "excalidraw", "version": 2, "source": "formicaria", "elements": els, "appState": {"viewBackgroundColor": "#ffffff"},
                       "files": {"f1": {"mimeType": "image/png", "id": "f1", "dataURL": PIXEL, "created": 1}}})


def a_board_in_a_note(ff: Path, work: Path) -> None:
    """**A board embedded in a note is seen in the note** (the owner, 2026-12-18: *"if I embed a board in a
    note, there is no way to have it visualized from the note itself?"*): drawn whole in its own letters,
    nothing moving as it arrives, again when the board changes, in the editor too; pressed, the board
    opens, and Back is where the note was left. One far down the note loads no drawing code until near."""
    who = "someone with a board in a note"
    made = bc.post("/api/create_notes", {"vault": "", "notes": [{"title": "Plan board", "body": board_scene("Two steps")}]})
    board = made[0]["id"]
    bc.post("/api/set_property", {"id": board, "key": "view", "value": "board"})
    filler = "\n\n".join(f"Paragraph {i} around the board, with words enough for a line of its own." for i in range(1, 61))
    notes = bc.post("/api/create_notes", {"vault": "", "notes": [
        {"title": "With a board", "body": f"First words.\n\n![](note:{board})\n\n{filler}"},
        {"title": "Board far down", "body": f"{filler}\n\n![](note:{board})\n\nLast words."}]})
    near, far = (n["id"] for n in notes)
    code = "performance.getEntriesByType('resource').filter((e) => /\\/prod-|excalidraw|\\/fonts\\//i.test(e.name) && !/asset-path|css/.test(e.name))"
    m = launch(ff, work / "profile-board", f"{SERVER}/f/note/{far}", 'user_pref("browser.window.width", 1280);\nuser_pref("browser.window.height", 860);\n')
    pic = "document.querySelector('.board-picture')"
    try:
        check(who, "far down a note: the frame is there", bool(wait_for(m, f"return !!{pic}", 20)))
        time.sleep(1)
        early = content(m, f"return [{pic}.querySelector('svg') === null, {code}.map((e) => e.name.split('/').pop())];")
        check(who, "and no drawing code was fetched for it yet", early[0] and not early[1], str(early))
        before = content(m, f"return Math.round({pic}.getBoundingClientRect().height);")
        content(m, f"{pic}.scrollIntoView({{ block: 'center' }}); window.fmT = performance.now(); return 1;")
        there = wait_for(m, f"if (!{pic}.querySelector('svg')) return false; window.fmT2 ??= performance.now(); return true;", 20)
        took = content(m, "return Math.round((window.fmT2 ?? 0) - window.fmT);") if there else None
        check(who, "scrolled to, it is drawn", bool(there))
        after = content(m, f"return Math.round({pic}.getBoundingClientRect().height);")
        check(who, "its frame was already the right size: nothing moves", before == after and before > 60, f"{before} then {after}")
        size = content(m, f"return {code}.reduce((n, e) => n + e.decodedBodySize, 0);")
        print(f"usability:      a board's picture: drawn within {took} ms of scrolling to it, {round((size or 0) / 1e6, 1)} MB of local code and letters")

        goto(m, f"{SERVER}/f/note/{near}", 2)
        wait_for(m, f"return !!{pic}?.querySelector('svg')", 20)
        time.sleep(1)
        seen = content(m, f"""const p = {pic}, s = p.querySelector('svg'), r = p.getBoundingClientRect(), b = s.viewBox.baseVal;
            const page = document.querySelector('main').getBoundingClientRect();
            const all = [...s.querySelectorAll('path, text, image')].map((e) => e.getBoundingClientRect());
            return {{ json: /"elements"|strokeColor/.test(document.querySelector('main').textContent), words: s.querySelector('text')?.textContent,
              image: s.querySelectorAll('image').length, links: s.querySelectorAll('a').length, within: r.left >= page.left && r.right <= page.right + 1,
              out: all.filter((e) => e.left < r.left - 1 || e.right > r.right + 1 || e.top < r.top - 1 || e.bottom > r.bottom + 1).length,
              shape: Math.abs(r.width / r.height - b.width / b.height) / (b.width / b.height), marks: all.length,
              letters: [...document.fonts].some((f) => /Excalifont/.test(f.family) && f.status === 'loaded') }};""")
        check(who, "in the note: a picture, not the board's JSON", seen["words"] == "Two steps" and not seen["json"] and seen["marks"] >= 4 and seen["image"] == 1, str(seen))
        check(who, "in the board's own hand-drawn letters", seen["letters"], str(seen))
        check(who, "whole, inside its frame and the page, in its own shape", seen["within"] and not seen["out"] and seen["shape"] < 0.05, str(seen))
        check(who, "a link on the board is no second thing to press", seen["links"] == 0)
        layout(m, who, "a note with a board")
        for theme in ("light", "dark"):
            content(m, f"window.fmTheme ??= document.documentElement.dataset.theme; document.documentElement.dataset.theme = '{theme}'; return 1;")
            time.sleep(0.4)
            shot = m.cmd("WebDriver:TakeScreenshot", {"full": False, "hash": False})["value"]
            (work / f"board-in-note-{theme}.png").write_bytes(base64.b64decode(shot))

        # Drawn on elsewhere while this note is open: the picture follows, and the note stays where it is.
        content(m, "const b = [document.scrollingElement, ...document.querySelectorAll('main, main *')].filter((e) => e.scrollHeight > e.clientHeight + 4 && (e === document.scrollingElement || /auto|scroll/.test(getComputedStyle(e).overflowY))).sort((a, b) => b.scrollHeight - a.scrollHeight)[0]; window.fmBox = b; b.scrollTop = 120; return 1;")
        time.sleep(0.5)
        now = bc.post("/api/get", {"id": board})
        bc.post("/api/update_body", {"id": board, "body": board_scene("Three steps", 3), "base": now.get("version", "")})
        check(who, "the board drawn on elsewhere: the picture follows", bool(wait_for(m, f"return {pic}?.querySelector('text')?.textContent === 'Three steps'", 15)))
        check(who, "and the note stays where it was", abs(content(m, "return window.fmBox.scrollTop") - 120) <= 3, str(content(m, "return window.fmBox.scrollTop")))

        def point(find: str) -> list:
            return content(m, f"const r = {find}.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round((Math.max(r.top, 80) + Math.min(r.bottom, innerHeight)) / 2)];")

        def press(find: str) -> None:
            x, y = point(find)
            m.cmd("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
                {"type": "pointerMove", "duration": 0, "origin": "viewport", "x": x, "y": y}, {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
            m.cmd("WebDriver:ReleaseActions", {})

        # Pressed with the mouse: the board opens beside the note, as any note linked there. Drawn on,
        # the picture in the note follows; closed, the note is where it was.
        canvas = "document.querySelector('aside.item .board-host canvas.interactive')"
        marks = f"return {pic}?.querySelectorAll('svg path').length ?? 0;"
        press(pic)
        SEEN = "const r = %s?.getBoundingClientRect(); return !!r && r.width > 250 && r.height > innerHeight * 0.5;"
        check(who, "pressed, the board opens beside the note, with room to draw on", bool(wait_for(m, SEEN % canvas, 20)), str(content(m, f"const r = {canvas}?.getBoundingClientRect(); return [location.pathname, r?.width, r?.height];")))
        time.sleep(1.5)
        layout(m, who, "a board beside a note")
        had = content(m, marks)
        content(m, "document.querySelector('aside.item .excalidraw').focus(); return 1;")
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "k", "actions": [{"type": "keyDown", "value": "r"}, {"type": "keyUp", "value": "r"}]}]})
        time.sleep(0.3)
        x, y = point(canvas)
        drag(m, (x - 40, y + 60), (x + 60, y + 130))
        time.sleep(3)
        shot = m.cmd("WebDriver:TakeScreenshot", {"full": False, "hash": False})["value"]
        (work / "board-beside.png").write_bytes(base64.b64decode(shot))
        check(who, "drawn on there, the picture in the note follows", bool(wait_for(m, marks.replace("return", "return (").replace(" ?? 0;", f" ?? 0) > {had};"), 15)), f"{had} then {content(m, marks)}")
        content(m, "const b = [...document.querySelectorAll('aside.item button')].find((b) => /^close/i.test(b.getAttribute('aria-label') || b.title || '')); b?.click(); return !!b;")
        check(who, "the board closed", bool(wait_for(m, "return !document.querySelector('aside.item .board-host')", 10)))
        time.sleep(0.6)
        check(who, "the note is where it was", abs(content(m, "return window.fmBox.scrollTop") - 120) <= 3, str(content(m, "return window.fmBox.scrollTop")))

        # Writing in the note: the picture stays a picture, and pressing it still opens the board.
        press("[...document.querySelectorAll('main p')].find((p) => p.textContent.startsWith('Paragraph 2 '))")
        check(who, "writing in the note: the board is still a picture", bool(wait_for(m, "return !!document.querySelector('.cm-content .board-picture svg')", 20)))
        press("document.querySelector('.cm-content .board-picture')")
        check(who, "and opens when pressed there", bool(wait_for(m, SEEN % canvas, 20)))

        # A narrow window: the board takes the note's place, and Back is the note where it was left.
        m.cmd("WebDriver:SetWindowRect", {"width": 700, "height": 860})
        goto(m, f"{SERVER}/f/note/{near}", 2)
        wait_for(m, f"return !!{pic}?.querySelector('svg')", 20)
        tall = "[document.scrollingElement, ...document.querySelectorAll('main, main *')].filter((e) => e.scrollHeight > e.clientHeight + 4 && (e === document.scrollingElement || /auto|scroll/.test(getComputedStyle(e).overflowY))).sort((a, b) => b.scrollHeight - a.scrollHeight)[0]"
        content(m, f"{tall}.scrollTop = 120; return 1;")
        time.sleep(0.6)
        inside = content(m, f"const r = {pic}.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;")
        check(who, "in a narrow window the picture fits the width", inside is True)
        layout(m, who, "a note with a board, narrow")
        press(pic)
        check(who, "narrow: pressed, the board takes the note's place", bool(wait_for(m, f"if (!location.pathname.endsWith('{board}')) return false; " + SEEN % "document.querySelector('.board-host canvas.interactive')", 20)), str(content(m, "return location.pathname")))
        content(m, "history.back(); return 1;")
        check(who, "Back: the note, its picture there", bool(wait_for(m, f"return location.pathname.endsWith('{near}') && !!{pic}?.querySelector('svg')", 20)), str(content(m, "return location.pathname")))
        time.sleep(1)
        top = content(m, f"return {tall}.scrollTop;")
        check(who, "and where it was left", abs(top - 120) <= 3, f"left at 120px, now {top}px")
        same = bc.post("/api/get", {"id": near}).get("body", "")
        check(who, "with the note's text as it was", same.startswith(f"First words.\n\n![](note:{board})") and same.rstrip().endswith(filler[-40:]), same[:120])
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the walk ran to its end", False, f"{repr(e)[:300]} {traceback.format_exc()[-400:]}")
    bc.stop(ff)


def a_board_exported(ff: Path, work: Path) -> None:
    """**A note with a board, taken out of formicaria** (2026-12-19): ⋯ → Export → Web page and → PDF, with
    the board far down the note and never scrolled to. Both files hold its picture, in light."""
    who = "someone exporting a note with a board"
    board = bc.post("/api/create_notes", {"vault": "", "notes": [{"title": "Export board", "body": board_scene("Exported steps")}]})[0]["id"]
    bc.post("/api/set_property", {"id": board, "key": "view", "value": "board"})
    filler = "\n\n".join(f"Paragraph {i} before the board, with words enough for a line of its own." for i in range(1, 61))
    note = bc.post("/api/create_notes", {"vault": "", "notes": [{"title": "To export", "body": f"{filler}\n\n![](note:{board})\n\nLast words."}]})[0]["id"]
    out = work / "exported"
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir()
    pdf = out / "note.pdf"
    m = launch(ff, work / "profile-export", f"{SERVER}/f/note/{note}",
               f'user_pref("browser.download.dir", "{out}");\nuser_pref("browser.download.folderList", 2);\n'
               'user_pref("print.always_print_silent", true);\nuser_pref("print_printer", "Mozilla Save to PDF");\n'
               'user_pref("print.printer_Mozilla_Save_to_PDF.print_to_file", true);\n'
               f'user_pref("print.printer_Mozilla_Save_to_PDF.print_to_filename", "{pdf}");\n')

    def choose(words: str) -> bool:
        """⋯ → Export → the entry that says so."""
        for find in ("main button[title*='ptions'], main button[aria-label*='ptions']", "Export", words):
            by = f"[...document.querySelectorAll({json.dumps(find)})].find((b) => b.offsetParent)" if "[" in find else \
                f"[...document.querySelectorAll('button')].find((b) => b.offsetParent && b.textContent.trim().startsWith({json.dumps(find)}))"
            if not wait_for(m, f"const b = {by}; b?.click(); return !!b;", 8):
                print(f"usability:      not found: {find}; buttons: {content(m, 'return [...document.querySelectorAll(`main button`)].filter((b) => b.offsetParent).map((b) => b.getAttribute(`aria-label`) || b.textContent.trim()).slice(0, 30)')}")
                return False
            time.sleep(0.4)
        return True
    try:
        check(who, "set up: the board far down is not drawn", bool(wait_for(m, "const p = document.querySelector('.board-picture'); return p && !p.querySelector('svg')", 20)))
        check(who, "⋯ → Export → Web page", choose("Web page"))
        page = None
        for _ in range(80):
            page = next(iter(out.glob("*.html")), None)
            if page and page.stat().st_size and not list(out.glob("*.part")):
                break
            time.sleep(0.25)
        html = page.read_text() if page else ""
        check(who, "the web page holds the board's picture, with its words and photo", "<svg" in html and "Exported steps" in html and "data:image/png" in html, f"{page}, {len(html)} characters")
        check(who, "and no button to nowhere, nor the board's JSON", bool(html) and "board-picture" not in html and '"elements"' not in html)
        check(who, "⋯ → Export → PDF", choose("PDF"))
        for _ in range(120):
            if pdf.exists() and b"%%EOF" in pdf.read_bytes()[-2048:]:
                break
            time.sleep(0.25)
        check(who, "a PDF is made", pdf.exists() and pdf.stat().st_size > 5000, str(list(out.iterdir())))
        check(who, "the page is formicaria's again after", bool(wait_for(m, "return !document.querySelector('.print-page') && !document.documentElement.classList.contains('printing') && !!document.querySelector('main .read')", 10)))
        # While it is being written, the same entries give the same note.
        page_file = page
        if page_file:
            page_file.rename(out / "read.html")
        content(m, "document.querySelector('main .read p').click(); return 1;")
        check(who, "set up: the note is being written", bool(wait_for(m, "return !!document.querySelector('main .cm-content')", 15)))
        check(who, "⋯ → Export → Web page, while writing", choose("Web page"))
        again = None
        for _ in range(60):
            again = next((f for f in out.glob("*.html") if f.name != "read.html" and f.stat().st_size), None)
            if again and not list(out.glob("*.part")):
                break
            time.sleep(0.25)
        said = again.read_text() if again else ""
        check(who, "the whole note and its board, while writing too", "Paragraph 60 " in said and "<svg" in said and "Last words." in said, f"{again}, {len(said)} characters")
        page = out / "read.html" if page_file else None
        # The PDF, read in the browser's own viewer: every page of the note, and nothing but the note.
        goto(m, pdf.as_uri(), 2)
        wait_for(m, "return !!(window.wrappedJSObject || window).PDFViewerApplication?.pdfDocument", 20)
        got = content(m, """return (async () => { const d = (window.wrappedJSObject || window).PDFViewerApplication.pdfDocument; let t = '';
            for (let i = 1; i <= d.numPages; i++) { const c = await (await d.getPage(i)).getTextContent(); for (const x of c.items) t += x.str + ' '; }
            return { pages: d.numPages, text: t.replace(/\\s+/g, ' ') }; })();""") or {}
        text = got.get("text", "")
        check(who, "the PDF holds the whole note, over its pages: first words, last words, the board", got.get("pages", 0) > 1 and all(w in text for w in ("To export", "Paragraph 1 ", "Paragraph 60 ", "Exported steps", "Last words.")), f"{got.get('pages')} pages: …{text[-200:]}")
        check(who, "and nothing of formicaria's own page", "Find or do" not in text and "Your library" not in text.lower() and "Back up now" not in text, text[:200])
        # Seen: the web page as a browser shows it, at the board.
        if page:
            goto(m, page.as_uri(), 2)
            at = content(m, "const s = document.querySelector('svg'); s.scrollIntoView({ block: 'center' }); const r = s.getBoundingClientRect(); return [r.width, r.height, r.right <= innerWidth];")
            check(who, "opened on its own, the picture has its size and fits", at[0] > 200 and at[1] > 60 and at[2], str(at))
            (work / "board-exported.png").write_bytes(base64.b64decode(m.cmd("WebDriver:TakeScreenshot", {"full": False, "hash": False})["value"]))
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the walk ran to its end", False, f"{repr(e)[:300]} {traceback.format_exc()[-400:]}")
    bc.stop(ff)


def a_working_session(ff: Path, work: Path) -> None:
    """**One sitting, everything at once** (the owner, 2026-12-18: *"fluid shifts, switches … not tested
    only separately but also in realistic usage scenarios"*). Two long notes (one being read, one being
    written), a list of notes, two web pages and a note in the panel beside them, gone round again and
    again in no tidy order, with what happens meanwhile: words typed, a passage brought in, tabs unloaded
    for memory, a note's link followed and stepped back from, the note beside a page loaded again. After
    every switch: the place is the same, nothing moved to get there, and the words typed are kept."""
    import http.server
    import threading
    who = "someone working with notes and web pages at once"

    def long(name: str, first: str = "") -> str:
        return first + "\n\n".join(f"Paragraph {i} of {name}, with enough words in it to be read as a line of its own." for i in range(1, 161))
    sketch = bc.post("/api/create_notes", {"vault": "", "notes": [{"title": "Sitting board", "body": board_scene("Sitting")}]})[0]["id"]
    bc.post("/api/set_property", {"id": sketch, "key": "view", "value": "board"})
    made = bc.post("/api/create_notes", {"vault": "", "notes": [
        {"title": "Read here", "body": long("the one read", f"![](note:{sketch})\n\n")}, {"title": "Written here", "body": long("the one written")},
        {"title": "Beside here", "body": long("the one beside")},
        *[{"title": f"Session entry {i}", "body": f"Entry {i}."} for i in range(60)]]})
    reading, writing, beside, other = (made[k]["id"] for k in range(4))
    html = ("<!doctype html><title>Long page</title><main>" + "".join(f"<p>Paragraph {i} of a web page, as long as the others are.</p>" for i in range(1, 301)) + "</main>").encode()

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", DL_PORT + 2), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    web = f"http://localhost:{DL_PORT + 2}"
    tabs = {"read": reading, "write": writing, "list": "/f/timeline", "web1": "/one.html", "web2": "/two.html"}
    m = launch(ff, work / "profile-session", f"{SERVER}/f/note/{reading}")
    at = "gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec.includes(%s))"
    # Where the tallest scrolling box is, in pixels; and what moved since the tab was shown.
    SPOT = """const b = [document.scrollingElement, ...document.querySelectorAll('main, main *')]
        .filter((e) => e.scrollHeight > e.clientHeight + 4 && (e === document.scrollingElement || /auto|scroll/.test(getComputedStyle(e).overflowY)))
        .sort((a, b) => b.scrollHeight - a.scrollHeight)[0]; return b ? Math.round(b.scrollTop) : null;"""
    WATCH = """window.fmMoved = []; document.addEventListener('scroll', (e) => { if (!document.hidden) window.fmMoved.push(Math.round((e.target.scrollTop ?? scrollY))); }, true); return 1;"""

    def show(name: str, settle: float = 0.6):
        chrome(m, f"gBrowser.selectedTab = {at % json.dumps(tabs[name])}; return 1;")
        for _ in range(40):
            if handles_where(m, tabs[name]) and wait_for(m, "return document.readyState === 'complete' && !document.hidden", 1):
                break
            time.sleep(0.1)
        time.sleep(settle)

    def spot():
        return content(m, SPOT)

    left: dict = {}

    def same(name: str, slack: int = 3) -> str:
        """Empty when `name`, in front now, is where it was left."""
        now = spot()
        return "" if now is not None and abs(now - left[name]) <= slack else f"{name}: left at {left[name]}px, now {now}px"

    try:
        for part in ("write", "list"):
            url = f"{SERVER}/f/note/{writing}" if part == "write" else f"{SERVER}/f/timeline"
            chrome(m, f"gBrowser.addTab({json.dumps(url)}, {{ triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }}); return 1;")
        for part in ("one", "two"):
            chrome(m, f"gBrowser.addTab({json.dumps(f'{web}/{part}.html')}, {{ triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({{}}) }}); return 1;")
        time.sleep(4)
        for name, px in (("read", 2300), ("list", 900), ("web1", 1700), ("web2", 4100), ("write", 1900)):
            show(name, 1.5)
            content(m, SPOT.replace("return b ? Math.round(b.scrollTop) : null;", f"b.scrollTop = {px}; return 1;"))
            time.sleep(0.4)
            if name == "write":
                box = content(m, "const p = [...document.querySelectorAll('main p')].find((p) => { const r = p.getBoundingClientRect(); return r.top > innerHeight * 0.45; }).getBoundingClientRect(); return [p.left + 60, p.top + p.height / 2];")
                m.cmd("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": [
                    {"type": "pointerMove", "duration": 0, "origin": "viewport", "x": int(box[0]), "y": int(box[1])},
                    {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}]}]})
                m.cmd("WebDriver:ReleaseActions", {})
                check(who, "a click on the text starts writing there", bool(wait_for(m, "return !!document.querySelector('.cm-content')")))
                time.sleep(2)
            content(m, WATCH)
            left[name] = spot()
        check(who, "set up: five tabs, each left somewhere down its page", all((v or 0) > 300 for v in left.values()), str(left))

        # Round and round, in no tidy order, writing a word at each return to the note being written.
        wrong, moved, words = [], [], []
        order = "read web1 write web2 list web1 read write list read web2 write read list web1 web2 write".split()
        for n, name in enumerate(order):
            content(m, "window.fmMoved = []; return 1;")
            show(name, 0.4)
            wrong += [w] if (w := same(name)) else []
            far = [y for y in (content(m, "return window.fmMoved") or []) if abs(y - left[name]) > 3]
            moved += [f"{name} went through {far[:4]}"] if far else []
            if name == "write":
                word = f"typedword{n}"
                m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "k", "actions": [a for c in word + " " for a in ({"type": "keyDown", "value": c}, {"type": "keyUp", "value": c})]}]})
                words.append(word)
                time.sleep(0.3)
                left[name] = spot()
        check(who, "seventeen switches: every tab where it was left", not wrong, "; ".join(wrong)[:400])
        check(who, "and nothing moved on the way there", not moved, "; ".join(moved)[:400])
        time.sleep(1.5)
        body = str(bc.post("/api/get", {"id": writing}).get("body", ""))
        check(who, "every word typed between switches is in the note, together", all(w in body for w in words) and " ".join(words) in body, f"{words} in {body[body.find(words[0]) - 40:][:160]!r}")

        # The panel beside: its note scrolled, then the web tabs and formicaria's own in turn.
        show("web1")
        chrome(m, "window.formicariaBeside(); return 1;")
        time.sleep(3)
        chrome(m, f"document.getElementById('formicaria-panel-browser').fixupAndLoadURIString('{SERVER}/f/note/{beside}?side', {{ triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() }}); return 1;")
        for _ in range(40):
            if (in_panel(m, SPOT.replace("return b ? Math.round(b.scrollTop) : null;", "if (!b || b.scrollHeight < 4000) return 0; b.scrollTop = 2600; return 1;")) == 1):
                break
            time.sleep(0.25)
        time.sleep(1)
        was = in_panel(m, SPOT)
        wrong = []
        for name in "web2 read web1 list write web2 web1".split():
            show(name, 0.4)
            now = in_panel(m, SPOT)
            seen = (chrome(m, BESIDE_STATE) or {}).get("panel")
            wrong += [f"after {name}: {was} then {now}"] if not was or now is None or abs((now or 0) - was) > 3 else []
            wrong += [f"after {name}: not on screen"] if not seen else []
        check(who, "the note beside stays on screen and keeps its place through web pages and formicaria's own", not wrong, "; ".join(wrong)[:300])
        chrome(m, "window.formicariaBeside(); return 1;")
        time.sleep(1)
        wrong = []
        for name in ("read", "write", "list"):
            show(name)
            left[name] = spot()
        # Brought into the note being written, from elsewhere, while its tab is behind; then written in again.
        show("web1")
        bc.post("/api/put", {"to": {"note": writing}, "md": "Put in from elsewhere."})
        time.sleep(0.5)
        show("write", 1.5)
        check(who, "brought into the note being written: its place is kept", not same("write"), same("write"))
        m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "k", "actions": [a for c in "afterwards " for a in ({"type": "keyDown", "value": c}, {"type": "keyUp", "value": c})]}]})
        words.append("afterwards")
        time.sleep(2.5)
        body = str(bc.post("/api/get", {"id": writing}).get("body", ""))
        said = content(m, "return document.querySelector('main').innerText.match(/.{0,40}(someone else|changed this note).{0,60}/i)?.[0] ?? ''")
        check(who, "and writing goes on where it was, with both in the note and no false conflict", " ".join(words) in body and "Put in from elsewhere." in body and not said, f"said {said!r}; words {' '.join(words) in body}, put {'Put in from elsewhere.' in body}")
        left["write"] = spot()
        # Meanwhile: something brought into the note being read, and tabs unloaded for memory.
        show("web2")
        left["web2"] = spot()
        bc.post("/api/put", {"to": {"note": reading}, "md": "Brought in from a page."})
        chrome(m, "".join(f"gBrowser.discardBrowser({at % json.dumps(tabs[n])}, true);" for n in ("write", "list")) + "return 1;")
        show("read", 1.5)
        check(who, "a passage brought in meanwhile: the note is where it was, with it in", not same("read") and bool(wait_for(m, "return document.querySelector('main').textContent.includes('Brought in from a page.')", 8)), same("read"))
        show("list", 2.5)
        check(who, "the list, unloaded for memory meanwhile: where it was", not same("list", 40), same("list", 40))
        seen = [w for w in words]
        show("write", 2.5)
        near = content(m, f"const r = document.createRange(); const w = document.createTreeWalker(document.querySelector('main'), 4); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.includes({json.dumps(seen[-1])})) {{ r.selectNode(n); const b = r.getBoundingClientRect(); return b.bottom > 0 && b.top < innerHeight; }} return false;")
        check(who, "the note being written, unloaded: what was being written is on the screen", near is True, f"at {spot()}px, left at {left['write']}px")

        # A link in a note, and Back.
        show("read")
        content(m, f"history.pushState(null, '', '/f/note/{other}'); dispatchEvent(new PopStateEvent('popstate', {{ state: null }})); return 1;")
        time.sleep(1.5)
        content(m, "history.back(); return 1;")
        time.sleep(2.5)
        check(who, "another note in the same tab, then Back: where it was", not same("read", 40), same("read", 40))

        # Home with a note beside it, loaded again.
        goto(m, f"{SERVER}/f/timeline", 3)
        content(m, f"sessionStorage.setItem('fm-item', JSON.stringify({{ path: '/f/timeline', id: '{beside}' }})); return 1;")
        m.cmd("WebDriver:Refresh")
        panel = "document.querySelector('aside.item .panel')"
        if wait_for(m, f"return {panel}?.scrollHeight > 4000", 10):
            content(m, f"{panel}.scrollTop = 2000; return 1;")
            time.sleep(0.6)
            m.cmd("WebDriver:Refresh")
        back = wait_for(m, f"const p = {panel}; return p && Math.abs(p.scrollTop - 2000) < 40", 10)
        check(who, "a note open beside a page, loaded again: still there, where it was", bool(back), str(content(m, f"return {panel}?.scrollTop ?? 'no note beside'")))
        # Its edge, dragged: wider, still so when loaded again, and never over the whole page.
        edge = "document.querySelector('.item-edge').getBoundingClientRect()"
        width = "return Math.round(document.querySelector('aside.item').getBoundingClientRect().width);"
        first = content(m, width)
        x, y = content(m, f"const r = {edge}; return [Math.round(r.left), Math.round(r.top + r.height / 2)];")
        drag(m, (x, y), (x - 90, y))
        wider = content(m, width)
        check(who, "the note beside is sized by dragging its edge", abs(wider - first - 90) <= 3, f"{first} then {wider}")
        m.cmd("WebDriver:Refresh")
        wait_for(m, f"return !!{panel}", 10)
        check(who, "and is as wide when loaded again", abs(content(m, width) - wider) <= 3, f"{wider} then {content(m, width)}")
        x = content(m, f"return Math.round({edge}.left);")
        drag(m, (x, y), (260, y))
        room = content(m, "return Math.round(document.querySelector('main.page').getBoundingClientRect().width);")
        check(who, "dragged as far as it goes, the page beside it still has room", room >= 300, f"{room}px left")
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the session ran to its end", False, f"{repr(e)[:300]} {traceback.format_exc()[-400:]}")
    srv.shutdown()
    bc.stop(ff)


def bringing_into_a_list(ff: Path, work: Path) -> None:
    """**A paper's title brought into an untitled reading list** (the owner, 2026-12-07: *"I was trying
    to put a paper title in the reading list of papers and couldn't find the note"*). The list has no
    title — its first line names it, as in the app — among notes that share its words. The chooser's
    search must offer it first, by that name and with its section, never as "Untitled"; once brought
    into, it is offered again before a word is typed."""
    who = "someone adding a paper to their reading list"
    made = bc.post("/api/create_notes", {"vault": "", "notes": [
        {"body": "# Reading List of Papers\n\n- [ ] Trails and pheromones, an earlier paper"},
        {"title": "Reading group minutes", "body": "We read two papers on lists of ant species."},
        {"title": "Papers on foraging", "body": "A list for the reading group."},
    ]})
    ids = [n["id"] for n in made] if isinstance(made, list) else []
    check(who, "set up: the notes are made", len(ids) == 3, str(made)[:200])
    if len(ids) != 3:
        return
    listed = ids[0]
    m = launch(ff, work / "profile-into-list", f"{SERVER}/f/home")
    try:
        time.sleep(5)
        host = chrome(m, f"return WebExtensionPolicy.getByID('{ADDON}')?.mozExtensionHostname")
        before = tell_addon(m, host, {"type": "notes-lately"})
        check(who, "a new browser has brought into nothing lately", before in ([], {}), str(before)[:200])
        for q in ("reading list", "papers", "reading"):
            hits = tell_addon(m, host, {"type": "search-notes", "q": q})
            hits = hits if isinstance(hits, list) else []
            first = hits[0] if hits else {}
            check(who, f"“{q}”: the reading list is offered first, by its first line, with its section",
                  first.get("id") == listed and first.get("title") == "Reading List of Papers" and bool(first.get("where")),
                  str(hits)[:300])
            check(who, f"“{q}”: no note is offered as “Untitled”", all(h.get("title") != "Untitled" for h in hits), str(hits)[:300])
        hit = (tell_addon(m, host, {"type": "search-notes", "q": "reading list"}) or [{}])[0]
        r = tell_addon(m, host, {"type": "bring-selection", "html": "<p>Ants that read the trail</p>",
                                 "text": "Ants that read the trail", "note": listed,
                                 "noteTitle": hit.get("title"), "where": hit.get("where")})
        body = (bc.post("/api/get", {"id": listed}) or {}).get("body", "")
        check(who, "the title lands in the reading list", bool(r.get("ok")) and "Ants that read the trail" in body,
              f"{str(r)[:200]} {body[:200]}")
        after = tell_addon(m, host, {"type": "notes-lately"})
        after = after if isinstance(after, list) else []
        check(who, "next time it is offered before a word is typed, by its name",
              bool(after) and after[0].get("id") == listed and after[0].get("title") == "Reading List of Papers",
              str(after)[:300])
        # As a person sees it (a picture, not a check: the chooser is closed to scripts): words dragged
        # over on a page, the icon pressed, then a word typed in its field.
        close_tabs(m, "moz-extension:")
        new_tab(m, "https://example.com/", 6)
        box = content(m, """const p = [...document.querySelectorAll('p')].find((e) => e.firstChild && e.firstChild.nodeType === 3 && e.firstChild.data.trim().length > 8);
                            const t = p && p.firstChild;
                            if (!t) return null; const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 8);
                            const a = r.getBoundingClientRect(); return [a.left + 1, a.top + a.height / 2, a.right - 1];""")
        if box:
            x0, y, x1 = int(box[0]), int(box[1]), int(box[2])
            def pointer(acts: list) -> None:
                m.cmd("WebDriver:PerformActions", {"actions": [{"type": "pointer", "id": "mouse", "parameters": {"pointerType": "mouse"}, "actions": acts}]})
                m.cmd("WebDriver:ReleaseActions")
            pointer([{"type": "pointerMove", "x": x0, "y": y}, {"type": "pointerDown", "button": 0},
                     {"type": "pointerMove", "x": x1, "y": y, "duration": 300}, {"type": "pointerUp", "button": 0}])
            time.sleep(1.2)
            chip = content(m, "const h = document.querySelector('formicaria-chip'); if (!h) return null; const r = h.getBoundingClientRect(); return [r.left, r.top];")
            if chip:
                cx, cy = int(chip[0] + 14), int(chip[1] + 14)
                pointer([{"type": "pointerMove", "x": cx, "y": cy}, {"type": "pointerDown", "button": 0}, {"type": "pointerUp", "button": 0}])
                time.sleep(1)
                shot = m.cmd("WebDriver:TakeScreenshot", {"full": False})["value"]
                (bc.CACHE / "chooser-lately.png").write_bytes(base64.b64decode(shot))
                m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions": [{"type": "keyDown", "value": "\uE004"}, {"type": "keyUp", "value": "\uE004"}]}]})
                keys = [a for ch in "reading" for a in ({"type": "keyDown", "value": ch}, {"type": "keyUp", "value": ch})]
                m.cmd("WebDriver:PerformActions", {"actions": [{"type": "key", "id": "kb", "actions": keys}]})
                m.cmd("WebDriver:ReleaseActions")
                time.sleep(1.5)
                shot = m.cmd("WebDriver:TakeScreenshot", {"full": False})["value"]
                (bc.CACHE / "chooser-search.png").write_bytes(base64.b64decode(shot))
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the browser still open", False, repr(e)[:200])
    bc.stop(ff)


DL_PORT = 8794


def serve_streamed_zips(payload: bytes):
    """**A site that builds its download as it sends it** (a repository's "Download all"): no length,
    no byte ranges, the bytes in slow pieces. A pause before the first byte cannot be resumed from
    such a download — the failure `decisions.md` 2026-12-07 removed."""
    import http.server
    import threading

    class H(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def do_GET(self):
            if self.path == "/dl.html":
                body = (b"<!doctype html><title>Repository</title>"
                        b"<a id=first href='/files/first.zip'>Download all</a> "
                        b"<a id=kept href='/files/kept.zip'>Download all</a>")
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            name = self.path.rsplit("/", 1)[-1]
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Disposition", f"attachment; filename={name}")
            self.send_header("Transfer-Encoding", "chunked")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            step = 16384
            try:
                for i in range(0, len(payload), step):
                    piece = payload[i:i + step]
                    self.wfile.write(f"{len(piece):x}\r\n".encode() + piece + b"\r\n")
                    self.wfile.flush()
                    time.sleep(0.15)
                self.wfile.write(b"0\r\n\r\n")
            except (BrokenPipeError, ConnectionResetError):
                pass  # the browser let this copy go (Keep in formicaria fetches its own)

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", DL_PORT), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def downloader(ff: Path, work: Path) -> None:
    """**A download from a site that builds it as it sends** (the owner, 2026-12-07: a "Download all"
    failed in formicaria's browser and worked in plain Firefox, and a pressed choice showed nothing).
    Firefox's own download must arrive whole while the question is open; *Downloads folder* leaves it
    to Firefox; *Keep in formicaria* makes the note and takes the copy out of Downloads; the pressed
    button shows it was pressed."""
    import io
    import random
    import zipfile
    who = "someone downloading a whole dataset"
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as z:
        z.writestr("readme.txt", "An invented dataset of ant trails.\n")
        z.writestr("trails.bin", random.Random(7).randbytes(300_000))
    payload = buf.getvalue()
    folder = work / "downloads-check"
    if folder.exists():
        shutil.rmtree(folder)
    folder.mkdir(parents=True)
    srv = serve_streamed_zips(payload)
    m = launch(ff, work / "profile-downloads", "about:blank",
               f'user_pref("browser.download.dir", "{folder}");\n'
               'user_pref("browser.download.folderList", 2);\n'
               'user_pref("browser.download.useDownloadDir", true);\n'
               'user_pref("browser.download.always_ask_before_handling_new_types", false);\n')

    def handles() -> list:
        hs = m.cmd("WebDriver:GetWindowHandles")
        return hs["value"] if isinstance(hs, dict) else hs

    try:
        time.sleep(4)
        goto(m, f"http://localhost:{DL_PORT}/dl.html", 2)
        page = m.cmd("WebDriver:GetWindowHandle")
        page = page["value"] if isinstance(page, dict) else page
        for link, choice in (("first", "downloads"), ("kept", "vault")):
            name = f"{link}.zip"
            content(m, f"document.getElementById('{link}').click(); return 1;")
            question = None
            for _ in range(30):
                time.sleep(0.5)
                for h in handles():
                    if h == page:
                        continue
                    try:
                        m.cmd("WebDriver:SwitchToWindow", {"handle": h})
                        if "choose.html" in m.cmd("WebDriver:GetCurrentURL")["value"]:
                            question = h
                            break
                    except RuntimeError:
                        continue
                if question:
                    break
            check(who, f"{name}: the question asks where it goes", bool(question))
            if not question:
                m.cmd("WebDriver:SwitchToWindow", {"handle": page})
                continue
            pressed = content(m, f"""document.getElementById('{choice}').click();
                const b = document.getElementById('{choice}');
                return {{ chosen: b.classList.contains('chosen'), others: [...document.querySelectorAll('button')]
                  .filter((x) => x !== b).every((x) => x.disabled), said: document.getElementById('status')?.textContent || '' }};""")
            check(who, f"{name}: the pressed choice shows, and says what happens",
                  pressed.get("chosen") is True and pressed.get("others") is True and bool(pressed.get("said")), str(pressed))
            time.sleep(2)
            check(who, f"{name}: the question closes by itself", question not in handles())
            m.cmd("WebDriver:SwitchToWindow", {"handle": page})
            if choice == "downloads":
                f = folder / name
                for _ in range(60):
                    if f.exists() and f.stat().st_size == len(payload) and not list(folder.glob("*.part")):
                        break
                    time.sleep(0.5)
                check(who, f"{name}: Downloads folder — the whole file arrives",
                      f.exists() and f.read_bytes() == payload,
                      f"in the folder: {[(p.name, p.stat().st_size) for p in folder.iterdir()]}, served {len(payload)}")
            else:
                note = None
                for _ in range(60):
                    note = next((p for p in (work / "vault").rglob("*.md")
                                 if name in p.read_text(errors="replace") and "localhost" in p.read_text(errors="replace")), None)
                    if note:
                        break
                    time.sleep(0.5)
                check(who, f"{name}: Keep in formicaria — a note holds it", bool(note))
                gone = False
                for _ in range(20):
                    gone = not (folder / name).exists() and not list(folder.glob(f"{link}*"))
                    if gone:
                        break
                    time.sleep(0.5)
                check(who, f"{name}: Keep in formicaria — nothing left in Downloads", gone,
                      f"in the folder: {[p.name for p in folder.iterdir()]}")
        m.cmd("Marionette:Quit", {"flags": ["eAttemptQuit"]})
    except Exception as e:  # noqa: BLE001
        check(who, "the browser still open", False, repr(e)[:200])
    finally:
        srv.shutdown()
    bc.stop(ff)


def main() -> None:
    work = bc.CACHE / "usability"
    bc.run(["pnpm", "-C", "ui", "build"], stdout=subprocess.DEVNULL)
    bc.run(["cargo", "build", "-q", "-p", "fm-serve"])
    if work.exists():
        bc.stop(work / "config" / "formicaria" / "browser" / "firefox")
        shutil.rmtree(work)
    (work / "config").mkdir(parents=True)
    (work / "vault").mkdir()
    env = dict(os.environ, XDG_CONFIG_HOME=str(work / "config"), FM_UI_DIST="ui/dist",
               FM_VAULT=str(work / "vault"), FM_VAULTS=str(work / "vaults.json"), FM_OPEN="0",
               # Firefox kept between runs, checked against Mozilla's signed sums each time (`browser_kit.rs`).
               FM_BROWSER_CACHE=str(bc.CACHE / "firefox-archives"),
               FM_AUTO_SHUTDOWN="0", FM_ADDR=f"127.0.0.1:{bc.PORT}",
               # The usage diary's sample and counts every 15 s, not 5 min, so this run sees them.
               FM_DIARY_EVERY="15",
               # The browser the server opens can be driven (and drawn nowhere), for the second day.
               MOZ_MARIONETTE="1", MOZ_REMOTE_ALLOW_SYSTEM_ACCESS="1", MOZ_HEADLESS="1")
    # Its words kept (2026-11-21: it stopped once while setting its browser up, and nothing said why).
    server_log = open(work / "server.log", "w")
    server = subprocess.Popen([str(ROOT / "target" / "debug" / "fm-serve")], cwd=ROOT, env=env,
                              stdout=server_log, stderr=subprocess.STDOUT)
    try:
        bc.wait_until_up()
        bc.post("/api/set_identity", {"name": "Check Reader", "email": "reader@example.org"})
        bc.post("/api/browser_setup")
        s = {}
        for _ in range(600):
            s = bc.post("/api/browser_status")
            if not s.get("busy"):
                break
            time.sleep(1)
        if s.get("error") or not s.get("installed"):
            bc.fail(f"setup: {s.get('error')} (the whole status: {json.dumps(s)[:400]})")
        ff = work / "config" / "formicaria" / "browser" / "firefox"
        # The media tools, kept between runs (yt-dlp and ffmpeg, ~150 MB): checked against the pins
        # by the server as on any computer; only not downloaded each time.
        tools = work / "config" / "formicaria" / "tools" / "media"
        if TOOLS_CACHE.exists():
            shutil.copytree(TOOLS_CACHE, tools, dirs_exist_ok=True)
        personas = {
            "returning": lambda: returning_user(ff, work), "new": lambda: new_person(ff, work),
            "second-day": lambda: opening_on_a_second_day(ff),
            "left-on-settings": lambda: left_on_settings(ff),
            "update-bar": lambda: update_bar(ff),
            "updated": lambda: after_an_update(ff),
            "privacy": lambda: privacy_minded(ff, work),
            "settings": lambda: settings_alone(ff, work),
            "storage": lambda: storage_cleanup(ff, work),
            "music": lambda: music_player(ff, work),
            "width": lambda: reading_width(ff, work),
            "look": lambda: look(ff, work),
            "audit": lambda: (first_hour_pictures(ff, work), first_hour_walk(ff, work)),
            "basics": lambda: first_hour_basics(ff, work),
            "shell": lambda: the_shell(ff, work),
            "backup": lambda: backs_up_by_itself(ff, work),
            "reader": lambda: saved_page_reader(work),
            "media": lambda: media_saver(ff, work),
            "researcher": lambda: researcher(ff, work),
            "pdf-reader": lambda: reading_pdfs(ff, work),
            "page-reader": lambda: reading_a_web_page(ff, work),
            "downloads": lambda: downloader(ff, work),
            "into-list": lambda: bringing_into_a_list(ff, work),
            "beside": lambda: note_beside_a_page(ff, work),
            "place": lambda: note_kept_in_place(ff, work),
            "board": lambda: a_board_in_a_note(ff, work),
            "board-export": lambda: a_board_exported(ff, work),
            "session": lambda: a_working_session(ff, work),
        }
        # `FM_USABILITY_ONLY=media` runs one while working on it; a release runs them all.
        only = os.environ.get("FM_USABILITY_ONLY", "").split(",")
        for name, persona in personas.items():
            if only != [""] and name not in only:
                continue
            if only == [""] and name in ("look", "audit"):
                continue  # pictures, on request
            try:
                persona()
            except Exception as e:  # noqa: BLE001 - a persona that cannot finish is a failure, said
                where = [f"{f.lineno}" for f in traceback.extract_tb(e.__traceback__) if f.filename == __file__]
                check("harness", "a persona ran to the end", False, f"{repr(e)[:300]} (lines {', '.join(where)})")
                bc.stop(ff)
        diary_kept(work)
    finally:
        server.terminate()
        if (work / "config" / "formicaria" / "tools" / "media").exists():
            shutil.copytree(work / "config" / "formicaria" / "tools" / "media", TOOLS_CACHE, dirs_exist_ok=True)
    failed = [r for r in results if not r[2]]
    print(f"usability: {len(results) - len(failed)} of {len(results)} checks passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
