// Config plugin: sign release builds with a private upload keystore instead of
// the React Native template's debug.keystore. That keystore (and its password,
// "android") ships identically in every RN project, so an APK signed with it can
// be "updated" by anyone — including a malicious build that inherits the app's
// data and session tokens.
//
// android/ is generated (`expo prebuild`), so the change lives here rather than
// in android/app/build.gradle. Credentials come from Gradle properties — put
// them in ~/.gradle/gradle.properties (never in the repo):
//
//   LABMATEMATIKA_UPLOAD_STORE_FILE=/absolute/path/labmatematika-upload.jks
//   LABMATEMATIKA_UPLOAD_STORE_PASSWORD=...
//   LABMATEMATIKA_UPLOAD_KEY_ALIAS=labmatematika
//   LABMATEMATIKA_UPLOAD_KEY_PASSWORD=...
//
// Release tasks fail fast when they're missing. Debug builds are unaffected.
// See docs/BUILD.md.
const { withAppBuildGradle } = require('expo/config-plugins');

const MARKER = '// @labmatematika release-signing';

const RELEASE_SIGNING_CONFIG = `
        release { ${MARKER}
            if (findProperty('LABMATEMATIKA_UPLOAD_STORE_FILE')) {
                storeFile file(findProperty('LABMATEMATIKA_UPLOAD_STORE_FILE'))
                storePassword findProperty('LABMATEMATIKA_UPLOAD_STORE_PASSWORD')
                keyAlias findProperty('LABMATEMATIKA_UPLOAD_KEY_ALIAS')
                keyPassword findProperty('LABMATEMATIKA_UPLOAD_KEY_PASSWORD')
            }
        }`;

const FAIL_FAST = `
${MARKER}: refuse to build a release without the private upload key.
gradle.taskGraph.whenReady { graph ->
    def wantsRelease = graph.allTasks.any { it.project == project && it.name.toLowerCase().contains('release') }
    if (wantsRelease && !findProperty('LABMATEMATIKA_UPLOAD_STORE_FILE')) {
        throw new GradleException(
            "Release signing not configured: set LABMATEMATIKA_UPLOAD_STORE_FILE and friends " +
            "in ~/.gradle/gradle.properties (see docs/BUILD.md).")
    }
}
`;

function applyReleaseSigning(gradle) {
  if (gradle.includes(MARKER)) return gradle;

  // 1. Add a `release` signing config after the template's `debug { ... }` one.
  const debugConfig = /(signingConfigs\s*\{\s*debug\s*\{[^}]*\})/;
  if (!debugConfig.test(gradle)) {
    throw new Error('with-release-signing: signingConfigs.debug not found in app/build.gradle');
  }
  let next = gradle.replace(debugConfig, `$1${RELEASE_SIGNING_CONFIG}`);

  // 2. Point the release build type at it (template uses signingConfigs.debug).
  const releaseBuildType = /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/;
  if (!releaseBuildType.test(next)) {
    throw new Error('with-release-signing: release buildType signingConfig not found');
  }
  next = next.replace(releaseBuildType, '$1signingConfig signingConfigs.release');

  return next + FAIL_FAST;
}

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') {
      throw new Error('with-release-signing: only Groovy build.gradle is supported');
    }
    cfg.modResults.contents = applyReleaseSigning(cfg.modResults.contents);
    return cfg;
  });
};

module.exports.applyReleaseSigning = applyReleaseSigning;
