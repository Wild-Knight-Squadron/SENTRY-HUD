#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""
SENTRY-HUD: Wayland GlobalShortcuts portal helper (org.freedesktop.portal.GlobalShortcuts).

Keeps a single session D-Bus connection open so KWin / xdg-desktop-portal
retains the shortcut session and delivers Activated signals even while
fullscreen Star Citizen has focus. Communicates via newline-delimited JSON
on stdout.
"""

import json
import os
import random
import signal
import sys


def emit(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def set_parent_death_signal():
    """Exit when the HUD process that started us dies (crash or kill).

    A crashed HUD used to leave this helper alive holding the Ctrl+Shift+S
    binding, so a fresh HUD start came up with no helper of its own and
    shortcut presses went to the leftover helper. PR_SET_PDEATHSIG makes the
    kernel kill us as soon as the parent goes, by any means. The portal drops
    our session when the D-Bus connection closes, so the binding frees up for
    the next HUD run. Best effort: never fail the helper because of this.
    """
    if not sys.platform.startswith("linux"):
        return
    try:
        import ctypes
        libc = ctypes.CDLL("libc.so.6", use_errno=True)
        PR_SET_PDEATHSIG = 1
        libc.prctl(PR_SET_PDEATHSIG, signal.SIGKILL, 0, 0, 0)
    except Exception:
        pass


def main():
    set_parent_death_signal()
    shortcut_id = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else "interact-mode"
    preferred_trigger = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else "CTRL+SHIFT+s"
    description = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] else "Toggle SENTRY HUD interact mode"

    try:
        import gi
        gi.require_version("Gio", "2.0")
        gi.require_version("GLib", "2.0")
        from gi.repository import Gio, GLib
    except Exception as exc:
        emit({"type": "error", "code": "no-gi", "message": str(exc)})
        return 1

    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    except Exception as exc:
        emit({"type": "error", "code": "no-bus", "message": str(exc)})
        return 1

    unique_name = bus.get_unique_name() or ""
    sender = unique_name.lstrip(":").replace(".", "_")
    if not sender:
        emit({"type": "error", "code": "no-sender", "message": "Could not determine D-Bus sender name"})
        return 1

    loop = GLib.MainLoop()

    def on_bus_disconnected(_conn):
        # If the session bus goes away the binding is gone with it. Exit so
        # we do not sit around holding a dead session; the HUD (or the next
        # HUD run) starts a fresh helper when it needs one.
        emit({"type": "error", "code": "bus-disconnected",
              "message": "Session bus disconnected; the shortcut helper is exiting."})
        loop.quit()

    try:
        bus.connect("disconnect", on_bus_disconnected)
    except Exception:
        pass

    portal_dest = "org.freedesktop.portal.Desktop"
    portal_path = "/org/freedesktop/portal/desktop"
    portal_iface = "org.freedesktop.portal.GlobalShortcuts"
    req_iface = "org.freedesktop.portal.Request"

    rand_tag = "%d_%d" % (os.getpid(), random.randint(1000, 999999))
    session_token = "sentry_hud_sess_%s" % rand_tag
    state = {"session_handle": None}

    def on_signal_exit(_signum, _frame):
        try:
            loop.quit()
        except Exception:
            pass

    signal.signal(signal.SIGTERM, on_signal_exit)
    signal.signal(signal.SIGINT, on_signal_exit)

    def watch_request(token, callback):
        req_path = "/org/freedesktop/portal/desktop/request/%s/%s" % (sender, token)
        sub_id = [0]

        def on_response(_conn, _sender_name, _obj_path, _iface, _sig, params):
            if sub_id[0]:
                try:
                    bus.signal_unsubscribe(sub_id[0])
                except Exception:
                    pass
                sub_id[0] = 0
            try:
                code = params.get_child_value(0).get_uint32()
                results = params.get_child_value(1).unpack()
            except Exception as exc:
                emit({"type": "error", "code": "bad-response", "message": str(exc)})
                loop.quit()
                return
            callback(code, results)

        sub_id[0] = bus.signal_subscribe(
            portal_dest,
            req_iface,
            "Response",
            req_path,
            None,
            Gio.DBusSignalFlags.NONE,
            on_response,
        )
        return req_path

    def on_activated(_conn, _sender_name, _obj_path, _iface, _sig, params):
        try:
            sess = params.get_child_value(0).get_string()
            sid = params.get_child_value(1).get_string()
            ts = int(params.get_child_value(2).get_uint64())
        except Exception:
            return
        if state["session_handle"] and sess != state["session_handle"]:
            return
        emit({"type": "activated", "id": sid, "timestamp": ts})

    bus.signal_subscribe(
        portal_dest,
        portal_iface,
        "Activated",
        portal_path,
        None,
        Gio.DBusSignalFlags.NONE,
        on_activated,
    )

    def bind_shortcut(session_handle):
        bind_token = "sentry_hud_bind_%s" % rand_tag

        def on_bound(code, results):
            if code != 0:
                emit({"type": "bound", "ok": False, "code": int(code), "message": "Shortcut binding cancelled or rejected"})
                return
            trigger = ""
            shortcuts = results.get("shortcuts") if isinstance(results, dict) else None
            if isinstance(shortcuts, list):
                for entry in shortcuts:
                    if isinstance(entry, (list, tuple)) and len(entry) >= 2 and entry[0] == shortcut_id:
                        meta = entry[1] if isinstance(entry[1], dict) else {}
                        trigger = str(meta.get("trigger_description") or "")
                        break
            emit({"type": "bound", "ok": True, "id": shortcut_id, "trigger": trigger or preferred_trigger})

        watch_request(bind_token, on_bound)
        shortcuts_arg = GLib.Variant(
            "a(sa{sv})",
            [
                (
                    shortcut_id,
                    {
                        "description": GLib.Variant("s", description),
                        "preferred_trigger": GLib.Variant("s", preferred_trigger),
                    },
                )
            ],
        )
        options_arg = GLib.Variant("a{sv}", {"handle_token": GLib.Variant("s", bind_token)})
        args = GLib.Variant.new_tuple(
            GLib.Variant("o", session_handle),
            shortcuts_arg,
            GLib.Variant("s", ""),
            options_arg,
        )
        try:
            bus.call_sync(
                portal_dest,
                portal_path,
                portal_iface,
                "BindShortcuts",
                args,
                None,
                Gio.DBusCallFlags.NONE,
                10000,
                None,
            )
        except Exception as exc:
            emit({"type": "error", "code": "bind-failed", "message": str(exc)})
            loop.quit()

    def list_then_bind(session_handle):
        list_token = "sentry_hud_list_%s" % rand_tag

        def on_listed(code, results):
            if code == 0 and isinstance(results, dict):
                shortcuts = results.get("shortcuts")
                if isinstance(shortcuts, list):
                    for entry in shortcuts:
                        if isinstance(entry, (list, tuple)) and len(entry) >= 2 and entry[0] == shortcut_id:
                            meta = entry[1] if isinstance(entry[1], dict) else {}
                            trigger = str(meta.get("trigger_description") or "")
                            if trigger:
                                emit({"type": "bound", "ok": True, "id": shortcut_id, "trigger": trigger, "restored": True})
                                return
            bind_shortcut(session_handle)

        watch_request(list_token, on_listed)
        args = GLib.Variant.new_tuple(
            GLib.Variant("o", session_handle),
            GLib.Variant("a{sv}", {"handle_token": GLib.Variant("s", list_token)}),
        )
        try:
            bus.call_sync(
                portal_dest,
                portal_path,
                portal_iface,
                "ListShortcuts",
                args,
                None,
                Gio.DBusCallFlags.NONE,
                10000,
                None,
            )
        except Exception:
            bind_shortcut(session_handle)

    def create_session():
        cs_token = "sentry_hud_cs_%s" % rand_tag

        def on_created(code, results):
            if code != 0:
                emit({"type": "error", "code": "session-failed", "message": "CreateSession returned %d" % int(code)})
                loop.quit()
                return
            sh = None
            if isinstance(results, dict) and results.get("session_handle"):
                sh = str(results["session_handle"])
            else:
                sh = "/org/freedesktop/portal/desktop/session/%s/%s" % (sender, session_token)
            state["session_handle"] = sh
            emit({"type": "session", "handle": sh})
            list_then_bind(sh)

        watch_request(cs_token, on_created)
        args = GLib.Variant.new_tuple(
            GLib.Variant(
                "a{sv}",
                {
                    "handle_token": GLib.Variant("s", cs_token),
                    "session_handle_token": GLib.Variant("s", session_token),
                },
            )
        )
        try:
            bus.call_sync(
                portal_dest,
                portal_path,
                portal_iface,
                "CreateSession",
                args,
                None,
                Gio.DBusCallFlags.NONE,
                10000,
                None,
            )
        except Exception as exc:
            emit({"type": "error", "code": "create-session-error", "message": str(exc)})
            loop.quit()

    GLib.idle_add(create_session)
    loop.run()
    return 0


if __name__ == "__main__":
    sys.exit(main())
