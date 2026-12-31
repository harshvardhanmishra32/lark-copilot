// Explicit opt-in for local macOS builds without a Developer ID certificate.
// Run before disk image creation so the archived app matches the tested app.
const path = require('node:path');

module.exports = async ({ electronPlatformName, appOutDir, packager }) => {
  if (electronPlatformName !== 'darwin' || process.env.LARK_LOCAL_ADHOC !== '1') return;
  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY !== 'false' || packager.forceCodeSigning) {
    throw new Error('Local ad-hoc signing requires explicit local mode and no required distribution signing.');
  }
  const { sign } = require('@electron/osx-sign');
  const app = path.join(appOutDir, packager.appInfo.productFilename + '.app');
  console.log('Local ad-hoc signature only (no Developer ID or notarization)');
  await sign({
    app,
    identity: '-',
    identityValidation: false,
    platform: 'darwin',
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    optionsForFile: () => ({
      entitlements: path.resolve(__dirname, '../electron/entitlements.mac.plist'),
      // Local ad-hoc builds have no Team ID for framework validation.
      hardenedRuntime: false,
      timestamp: 'none',
    }),
  });
};
