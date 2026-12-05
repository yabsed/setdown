#!/usr/bin/python3
"""org.mpris.MediaPlayer2 for Setdown's video player.

The keyboard's media keys, the desktop's media controls and the lock screen talk to players through this
interface. The interface and what each member answers follow Cine's service (vendor/cine/src/mpris.py,
GPL-3.0-or-later); the player itself is in another process, so this helper only keeps the last state the main
process told it (one JSON object per line on stdin) and prints each call as one JSON object on stdout.
Specification: https://specifications.freedesktop.org/mpris-spec/latest/
"""
import json
import os
import sys
import time

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib  # noqa: E402

ROOT = "org.mpris.MediaPlayer2"
PLAYER = "org.mpris.MediaPlayer2.Player"
PATH = "/org/mpris/MediaPlayer2"
XML = """
<node>
  <interface name='org.mpris.MediaPlayer2'>
    <method name='Raise'/>
    <method name='Quit'/>
    <property name='Identity' type='s' access='read'/>
    <property name='DesktopEntry' type='s' access='read'/>
    <property name='CanQuit' type='b' access='read'/>
    <property name='CanRaise' type='b' access='read'/>
    <property name='HasTrackList' type='b' access='read'/>
    <property name='SupportedUriSchemes' type='as' access='read'/>
    <property name='SupportedMimeTypes' type='as' access='read'/>
  </interface>
  <interface name='org.mpris.MediaPlayer2.Player'>
    <method name='Next'/>
    <method name='Previous'/>
    <method name='Pause'/>
    <method name='PlayPause'/>
    <method name='Stop'/>
    <method name='Play'/>
    <method name='Seek'><arg direction='in' name='Offset' type='x'/></method>
    <method name='SetPosition'><arg direction='in' name='TrackId' type='o'/><arg direction='in' name='Position' type='x'/></method>
    <signal name='Seeked'><arg name='Position' type='x'/></signal>
    <property name='PlaybackStatus' type='s' access='read'/>
    <property name='Metadata' type='a{sv}' access='read'/>
    <property name='CanSeek' type='b' access='read'/>
    <property name='LoopStatus' type='s' access='readwrite'/>
    <property name='Rate' type='d' access='read'/>
    <property name='MinimumRate' type='d' access='read'/>
    <property name='MaximumRate' type='d' access='read'/>
    <property name='Volume' type='d' access='readwrite'/>
    <property name='Position' type='x' access='read'/>
    <property name='CanGoNext' type='b' access='read'/>
    <property name='CanGoPrevious' type='b' access='read'/>
    <property name='CanPlay' type='b' access='read'/>
    <property name='CanPause' type='b' access='read'/>
    <property name='CanControl' type='b' access='read'/>
  </interface>
</node>
"""
TRACK = "/org/mpris/MediaPlayer2/Track/0"

# The last state the main process sent. `position` was true at `at` (this process's clock).
state = {"status": "Stopped", "title": "", "url": "", "length": 0.0, "position": 0.0, "rate": 1.0, "volume": 1.0,
         "loop": False, "previous": False, "next": False}
at = time.monotonic()
connection = None


def emit(message):
    sys.stdout.write(json.dumps(message) + "\n")
    sys.stdout.flush()


def microseconds(seconds):
    return int(max(0.0, seconds) * 1_000_000)


def position():
    """Where playback is now: the reported position, moved on by the time since it was reported."""
    moved = (time.monotonic() - at) * state["rate"] if state["status"] == "Playing" else 0.0
    now = state["position"] + moved
    return min(now, state["length"]) if state["length"] > 0 else now


def metadata():
    if state["status"] == "Stopped" and not state["title"]:
        return GLib.Variant("a{sv}", {})
    entries = {"mpris:trackid": GLib.Variant("o", TRACK), "mpris:length": GLib.Variant("x", microseconds(state["length"]))}
    if state["title"]:
        entries["xesam:title"] = GLib.Variant("s", state["title"])
    if state["url"]:
        entries["xesam:url"] = GLib.Variant("s", state["url"])
    return GLib.Variant("a{sv}", entries)


def player_property(name):
    if name == "PlaybackStatus":
        return GLib.Variant("s", state["status"])
    if name == "Metadata":
        return metadata()
    if name == "LoopStatus":
        return GLib.Variant("s", "Track" if state["loop"] else "None")
    if name == "Rate":
        return GLib.Variant("d", float(state["rate"]))
    if name == "MinimumRate":
        return GLib.Variant("d", 0.25)
    if name == "MaximumRate":
        return GLib.Variant("d", 4.0)
    if name == "Volume":
        return GLib.Variant("d", float(state["volume"]))
    if name == "Position":
        return GLib.Variant("x", microseconds(position()))
    if name == "CanGoNext":
        return GLib.Variant("b", bool(state["next"]))
    if name == "CanGoPrevious":
        return GLib.Variant("b", bool(state["previous"]))
    if name in ("CanPlay", "CanPause", "CanSeek", "CanControl"):
        return GLib.Variant("b", True)
    return None


def root_property(name):
    if name == "Identity":
        return GLib.Variant("s", "Setdown")
    if name == "DesktopEntry":
        return GLib.Variant("s", "setdown")
    if name == "CanRaise":
        return GLib.Variant("b", True)
    if name in ("CanQuit", "HasTrackList"):
        return GLib.Variant("b", False)
    if name in ("SupportedUriSchemes", "SupportedMimeTypes"):
        return GLib.Variant("as", [])
    return None


def on_get(_connection, _sender, _path, interface, name):
    return player_property(name) if interface == PLAYER else root_property(name)


def on_set(_connection, _sender, _path, interface, name, value):
    if interface != PLAYER:
        return False
    if name == "Volume":
        emit({"set": "Volume", "value": max(0.0, min(1.5, value.get_double()))})
        return True
    if name == "LoopStatus":
        # One file plays in a tab: a loop over a list is the loop over the file.
        emit({"set": "LoopStatus", "value": value.get_string() != "None"})
        return True
    return False


def on_call(_connection, _sender, _path, _interface, method, parameters, invocation):
    if method == "Seek":
        emit({"method": "Seek", "offset": parameters.get_child_value(0).get_int64() / 1_000_000})
    elif method == "SetPosition":
        # A position for another track than the one playing is stale and is ignored, as the specification says.
        if parameters.get_child_value(0).get_string() == TRACK:
            emit({"method": "SetPosition", "position": parameters.get_child_value(1).get_int64() / 1_000_000})
    elif method != "Quit":
        emit({"method": method})
    invocation.return_value(None)


def changed(names):
    if connection and names:
        values = {name: player_property(name) for name in names}
        connection.emit_signal(None, PATH, "org.freedesktop.DBus.Properties", "PropertiesChanged",
                               GLib.Variant("(sa{sv}as)", (PLAYER, values, [])))


WATCHED = {"status": "PlaybackStatus", "title": "Metadata", "url": "Metadata", "length": "Metadata", "rate": "Rate",
           "volume": "Volume", "loop": "LoopStatus", "previous": "CanGoPrevious", "next": "CanGoNext"}


def on_line(channel, _condition):
    global at
    try:
        status, line = channel.read_line()[:2]
    except GLib.Error:
        loop.quit()
        return False
    if status != GLib.IOStatus.NORMAL or not line:
        # The main process is gone, or stopped the service: the name leaves the bus with this process.
        loop.quit()
        return False
    try:
        message = json.loads(line)
    except ValueError:
        return True
    names = []
    for key, name in WATCHED.items():
        if key in message and message[key] != state[key]:
            state[key] = message[key]
            if name not in names:
                names.append(name)
    if "position" in message:
        state["position"] = float(message["position"])
        at = time.monotonic()
    changed(names)
    # The position is not announced as it moves, only when it jumps.
    if message.get("seeked") and connection:
        connection.emit_signal(None, PATH, PLAYER, "Seeked", GLib.Variant("(x)", (microseconds(position()),)))
    return True


def on_bus(bus, _name):
    global connection
    connection = bus
    for interface in Gio.DBusNodeInfo.new_for_xml(XML).interfaces:
        bus.register_object(PATH, interface, on_call, on_get, on_set)


loop = GLib.MainLoop()
# One name for each running Setdown, as the specification asks of a player that may run more than once.
name = f"org.mpris.MediaPlayer2.setdown.instance{os.getppid()}"
Gio.bus_own_name(Gio.BusType.SESSION, name, Gio.BusNameOwnerFlags.NONE, on_bus,
                 lambda _c, _n: emit({"owner": True, "name": name}), lambda _c, _n: emit({"owner": False}))
stdin = GLib.IOChannel.unix_new(sys.stdin.fileno())
GLib.io_add_watch(stdin, GLib.PRIORITY_DEFAULT, GLib.IOCondition.IN | GLib.IOCondition.HUP | GLib.IOCondition.ERR, on_line)
loop.run()
