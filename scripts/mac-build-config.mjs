import path from 'node:path';
import { releaseProvider } from './release-config.mjs';

export function removeEmptySigningVariables(env) {
  // GitHub secrets that are not configured become empty strings. The builder
  // treats CSC_LINK='' as a certificate path pointing at the staging folder.
  for (const key of ['CSC_LINK','MAC_CSC_LINK','CSC_KEY_PASSWORD','MAC_CSC_KEY_PASSWORD','APPLE_ID','APPLE_APP_SPECIFIC_PASSWORD','APPLE_TEAM_ID','APPLE_API_KEY','APPLE_API_KEY_ID','APPLE_API_ISSUER']) {
    if (env[key] !== undefined && !env[key].trim()) delete env[key];
  }
  return env;
}

export function macArtifactName(version, arch = 'universal', extension = 'dmg') {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Use a three-part release version.');
  if (!['universal','arm64','x64'].includes(arch) || !['dmg','zip'].includes(extension)) throw new Error('Invalid Mac architecture or artifact type.');
  return `Habibi-Cart-${version}-mac-${arch}.${extension}`;
}

export function macBuildConfig({ projectRoot, output, version, electronVersion, arch = 'universal', env = process.env }) {
  macArtifactName(version, arch);
  const signed = Boolean(env.CSC_LINK || env.MAC_CSC_LINK || (env.HABIBI_MAC_IDENTITY && env.HABIBI_MAC_IDENTITY !== '-'));
  const notarized = env.HABIBI_NOTARIZE === '1';
  if ((env.HABIBI_REQUIRE_SIGNING === '1' || notarized) && !signed) throw new Error('Configure a Mac Developer ID identity before requiring signing or notarization.');
  return {
    signed, notarized,
    config: {
      appId: 'com.habibij1gs.desktop', productName: 'Habibi Cart', executableName: 'Habibi Cart',
      electronVersion,
      directories: { output, buildResources: path.join(projectRoot, 'desktop') },
      files: ['dist/**/*','desktop/main.cjs','desktop/preload.cjs','desktop/icon.png','desktop/THIRD-PARTY-NOTICES.txt','package.json','!**/node_modules/**'],
      asar: true, npmRebuild: false, forceCodeSigning: signed,
      extraResources: [
        { from: 'tracking-runtime', to: 'tracking-runtime', filter: ['**/*'] },
        { from: 'tracking-runtime/node_modules', to: 'tracking-runtime/node_modules', filter: ['**/*'] }
      ],
      artifactName: `Habibi-Cart-${version}-mac-\${arch}.\${ext}`,
      // Unsigned/ad-hoc apps cannot use Squirrel.Mac updates. Keep them manual.
      publish: signed && notarized ? [releaseProvider] : null,
      mac: {
        target: [{ target:'dmg', arch:[arch] }, { target:'zip', arch:[arch] }],
        category: 'public.app-category.productivity',
        icon: path.join(projectRoot,'public/assets/dashboard-icon.png'),
        identity: signed ? env.HABIBI_MAC_IDENTITY || undefined : '-',
        hardenedRuntime: signed, gatekeeperAssess: false, notarize: notarized,
        mergeASARs: true,
        // Tracking selects its native prebuild by process.arch. Both app slices
        // carry these same files; keep each file intact instead of merging it.
        x64ArchFiles: 'Contents/Resources/tracking-runtime/node_modules/{better-sqlite3/prebuilds/darwin-arm64.node,better-sqlite3/prebuilds/darwin-x64.node,impit-darwin-arm64/impit-node.darwin-arm64.node,impit-darwin-x64/impit-node.darwin-x64.node}'
      },
      dmg: { title:`Habibi Cart ${version}`, sign:signed, contents:[
        { x:130,y:150,type:'file' }, { x:410,y:150,type:'link',path:'/Applications' }
      ] }
    }
  };
}
