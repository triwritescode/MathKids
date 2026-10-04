const { applyReleaseSigning } = require('../with-release-signing');

// Shape of the RN/Expo template's android/app/build.gradle signing section.
const TEMPLATE = `android {
    signingConfigs {
        debug {
            storeFile file('debug.keystore')
            storePassword 'android'
            keyAlias 'androiddebugkey'
            keyPassword 'android'
        }
    }
    buildTypes {
        debug {
            signingConfig signingConfigs.debug
        }
        release {
            signingConfig signingConfigs.debug
            minifyEnabled false
        }
    }
}
`;

describe('applyReleaseSigning', () => {
  const out = applyReleaseSigning(TEMPLATE);

  it('signs release with the private upload config, never the debug keystore', () => {
    const buildTypes = out.slice(out.indexOf('buildTypes'));
    expect(buildTypes).toMatch(/release \{\s*signingConfig signingConfigs\.release/);
    expect(buildTypes).toMatch(/debug \{\s*signingConfig signingConfigs\.debug/);
    expect(out).toContain("storeFile file(findProperty('LABMATEMATIKA_UPLOAD_STORE_FILE'))");
  });

  it('fails release builds fast when the key is not configured', () => {
    expect(out).toContain('Release signing not configured');
  });

  it('is idempotent', () => {
    expect(applyReleaseSigning(out)).toBe(out);
  });

  it('throws on an unrecognized template instead of silently skipping', () => {
    expect(() => applyReleaseSigning('android {}')).toThrow(/signingConfigs\.debug not found/);
  });
});
