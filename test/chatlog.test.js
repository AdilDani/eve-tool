const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ChatLogWatcher, parseChanges, decode } = require('../logger/chatlog');

// The layout of a real Local log: UTF-16, a byte-order mark before every
// line, the header, then one "EVE System" line per jump.
const HEADER = '﻿\r\n\r\n\r\n\r\n        ---------------------------------------------------------------\r\n\r\n          Channel ID:      local\r\n          Channel Name:    Local\r\n          Listener:        Test Pilot\r\n          Session started: 2026.11.11 12:38:50\r\n        ---------------------------------------------------------------\r\n\r\n';
const jump = (time, system) => `﻿[ 2026.11.11 ${time} ] EVE System > Channel changed to Local : ${system}\r\n`;
const say = (time, who, text) => `﻿[ 2026.11.11 ${time} ] ${who} > ${text}\r\n`;
const utf16 = (s) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]);

test('system changes are read from the Local log, chat lines ignored', () => {
  const text = decode(utf16(HEADER + jump('12:38:56', 'Rens') + say('12:39:10', 'Someone', 'o7') + jump('12:41:02', 'Frarn')));
  assert.deepStrictEqual(parseChanges(text), [
    { at: Date.UTC(2026, 10, 11, 12, 38, 56), system: 'Rens' },
    { at: Date.UTC(2026, 10, 11, 12, 41, 2), system: 'Frarn' },
  ]);
  assert.deepStrictEqual(parseChanges(jump('13:00:00', 'X-7OMU')).map((c) => c.system), ['X-7OMU']);
});

test('the watcher reports the current system at start, then each new jump', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evetool-chat-'));
  const file = path.join(dir, 'Local_20261111_123850_2118806698.txt');
  fs.writeFileSync(file, utf16(HEADER + jump('12:38:56', 'Rens') + jump('12:41:02', 'Frarn')));
  fs.writeFileSync(path.join(dir, 'Corp_20261111_123850_2118806698.txt'), utf16(HEADER + jump('12:50:00', 'Wrong')));
  const seen = [];
  const w = new ChatLogWatcher({ dir, onSystem: (c) => seen.push([c.system, !!c.initial, c.listener]) });
  w.poll(true);
  assert.deepStrictEqual(seen, [['Frarn', true, 'Test Pilot']], 'only the latest system at start, never the Corp channel');
  fs.appendFileSync(file, Buffer.from(say('12:42:00', 'Someone', 'hi') + jump('12:43:30', 'Gyng'), 'utf16le'));
  w.poll(false);
  assert.deepStrictEqual(seen.at(-1), ['Gyng', false, 'Test Pilot']);
  w.poll(false);
  assert.strictEqual(seen.length, 2, 'nothing is reported twice');
  assert.strictEqual(w.status().ok, true);
});

test('a missing log folder explains how to turn logging on', () => {
  const w = new ChatLogWatcher({ dir: path.join(os.tmpdir(), 'no-such-eve-folder-xyz'), onSystem: () => {} });
  const s = w.status();
  assert.strictEqual(s.ok, false);
  assert.match(s.text, /Log chat to file/);
});
