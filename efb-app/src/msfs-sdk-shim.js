// The EFB runtime exposes the avionics SDK as the global `msfssdk`
// (this is exactly how the EFB "global-externals:@microsoft/msfs-sdk" shim
// in third-party apps resolves @microsoft/msfs-sdk).
module.exports = globalThis.msfssdk;
