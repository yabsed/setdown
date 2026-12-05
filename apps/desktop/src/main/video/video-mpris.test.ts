import { describe, expect, it } from 'vitest';
import { readMprisCall } from './video-mpris';

const line = (value: unknown) => JSON.stringify(value);

describe('a line of the media-control helper', () => {
  it('is a call without arguments for each of the plain methods', () => {
    for (const method of ['Play', 'Pause', 'PlayPause', 'Stop', 'Next', 'Previous', 'Raise'])
      expect(readMprisCall(line({ method })), method).toEqual({ method });
  });

  it('carries seconds for a jump and for a position', () => {
    expect(readMprisCall(line({ method: 'Seek', offset: -5 }))).toEqual({ method: 'Seek', offset: -5 });
    expect(readMprisCall(line({ method: 'Seek', offset: 2.5 }))).toEqual({ method: 'Seek', offset: 2.5 });
    expect(readMprisCall(line({ method: 'SetPosition', position: 61.25 }))).toEqual({ method: 'SetPosition', position: 61.25 });
    expect(readMprisCall(line({ method: 'SetPosition', position: 0 }))).toEqual({ method: 'SetPosition', position: 0 });
  });

  it('is a setting for the volume and the loop, the volume kept within what the player takes', () => {
    expect(readMprisCall(line({ set: 'Volume', value: .5 }))).toEqual({ set: 'Volume', value: .5 });
    expect(readMprisCall(line({ set: 'Volume', value: 7 }))).toEqual({ set: 'Volume', value: 1.5 });
    expect(readMprisCall(line({ set: 'Volume', value: -1 }))).toEqual({ set: 'Volume', value: 0 });
    expect(readMprisCall(line({ set: 'LoopStatus', value: true }))).toEqual({ set: 'LoopStatus', value: true });
    expect(readMprisCall(line({ set: 'LoopStatus', value: false }))).toEqual({ set: 'LoopStatus', value: false });
  });

  it('is nothing when it is the helper\'s own news, a method the player has not, or a call without its number', () => {
    for (const value of [{ owner: true, name: 'org.mpris.MediaPlayer2.setdown.instance1' }, { owner: false }, { method: 'Quit' }, { method: 'OpenUri', uri: 'file:///etc/passwd' },
      { method: 'loadfile' }, { method: 'Seek' }, { method: 'Seek', offset: '5' }, { method: 'Seek', offset: null }, { method: 'SetPosition', position: -1 },
      { method: 'SetPosition', position: 'end' }, { set: 'Volume', value: 'loud' }, { set: 'LoopStatus', value: 'Track' }, { set: 'Shuffle', value: true }, { method: 7 }, {}])
      expect(readMprisCall(line(value)), line(value)).toBeNull();
  });

  it('is nothing when it is not an object in JSON', () => {
    for (const text of ['', 'PlayPause', '{', 'null', '7', '"Play"', '[]']) expect(readMprisCall(text), text).toBeNull();
  });

  it('never carries a number that is none', () => {
    // JSON has no way to write these, but a call must not depend on that.
    expect(readMprisCall('{"method":"Seek","offset":1e999}')).toBeNull();
    expect(readMprisCall('{"set":"Volume","value":1e999}')).toBeNull();
  });
});
