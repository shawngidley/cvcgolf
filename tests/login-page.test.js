'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isGuestSelected, applyGuestMode } = require('../js/login.js');

function els() {
  return { passwordGroup: { style: { display: '' } }, password: { required: true, value: '' }, button: { textContent: 'Sign In' } };
}
const sel = (guest) => ({ selectedIndex: 1, options: [{ dataset: {} }, { dataset: guest ? { guest: '1' } : {} }] });

test('selecting Guest hides the password, drops required, and says View as Guest', () => {
  const e = els(); e.password.value = 'typed-before';
  applyGuestMode(isGuestSelected(sel(true)), e);
  assert.equal(e.passwordGroup.style.display, 'none');
  assert.equal(e.password.required, false);
  assert.equal(e.password.value, '');
  assert.equal(e.button.textContent, 'View as Guest');
});

test('switching back to an owner restores the password field and Sign In', () => {
  const e = els();
  applyGuestMode(true, e);
  applyGuestMode(isGuestSelected(sel(false)), e);
  assert.equal(e.passwordGroup.style.display, '');
  assert.equal(e.password.required, true);
  assert.equal(e.button.textContent, 'Sign In');
});

test('the placeholder option is not Guest', () => {
  assert.equal(isGuestSelected({ selectedIndex: 0, options: [{ dataset: {} }] }), false);
  assert.equal(isGuestSelected({ selectedIndex: -1, options: [] }), false);
});

test('the page wires it up and uses the guest message', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  assert.match(html, /id="passwordGroup"/);
  const js = fs.readFileSync(path.join(__dirname, '../js/login.js'), 'utf8');
  assert.match(js, /Guest view is not available right now\. Please try again\./);
  assert.match(js, /dataset\.guest = '1'/);
});
