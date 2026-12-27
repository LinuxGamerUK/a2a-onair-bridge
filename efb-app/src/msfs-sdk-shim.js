// The EFB runtime exposes the avionics SDK as the global `msfssdk`
// (this is exactly how the EFB "global-externals:@microsoft/msfs-sdk" shim
// in third-party apps resolves @microsoft/msfs-sdk — bare global, no wrapper).
// Before anything else, fire a diagnostic beacon at the local bridge so we can
// see from bridge.log whether this script is executed at all.
try {
  var __b = new XMLHttpRequest();
  __b.open('GET', 'http://127.0.0.1:8791/api/efb-log?s=shim&m=' + encodeURIComponent('msfssdk=' + (typeof msfssdk)), true);
  __b.send();
} catch (e) { /* bridge may not be running */ }
module.exports = msfssdk;
