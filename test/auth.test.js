// Who needs the PIN: everyone coming in through the Cloudflare tunnel, and the PIN never in the address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viaTunnel, clientIp, pinFromRequest } from '../server/auth.js';

const req = (remoteAddress, headers = {}, extra = {}) => ({
  socket: { remoteAddress }, headers, get: h => headers[h.toLowerCase()], query: {}, body: {}, ...extra,
});

test('tunnel visitors are told apart from OBS and devices on the Wi-Fi', () => {
  assert.equal(viaTunnel(req('127.0.0.1', { 'cf-connecting-ip': '203.0.113.9' })), true);
  assert.equal(viaTunnel(req('::ffff:127.0.0.1', { 'cf-connecting-ip': '203.0.113.9' })), true);
  assert.equal(viaTunnel(req('127.0.0.1')), false, 'OBS on this PC');
  assert.equal(viaTunnel(req('192.168.1.40')), false, 'phone on the Wi-Fi');
  // A device on the Wi-Fi can't pretend to be a tunnel visitor (or hide behind someone else's address).
  assert.equal(viaTunnel(req('192.168.1.40', { 'cf-connecting-ip': '203.0.113.9' })), false);
  assert.equal(clientIp(req('127.0.0.1', { 'cf-connecting-ip': '203.0.113.9' })), 'cf:203.0.113.9');
});

test('the PIN is read from the header, never from the address', () => {
  assert.equal(pinFromRequest(req('127.0.0.1', { 'x-pin': '1234' })), '1234');
  assert.equal(pinFromRequest(req('127.0.0.1', {}, { query: { pin: '1234' } })), '');
});
