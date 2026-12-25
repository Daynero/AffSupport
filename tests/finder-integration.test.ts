import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AGENT_CAPABILITIES } from '../packages/shared/src/types.js';
import { DEV_PROFILE, PRODUCTION_PROFILE } from '../packages/shared/src/environment.js';

describe('Soty Finder image conversion integration', () => {
  const extension = readFileSync('packaging/FinderExtension/FinderSync.swift', 'utf8');
  const launcher = readFileSync('packaging/Launcher.swift', 'utf8');
  // The native bridge is split between the server factory (auth preHandler)
  // and the media-actions route module.
  const agent = [
    readFileSync('apps/agent/src/server/app.ts', 'utf8'),
    readFileSync('apps/agent/src/media-actions/routes.ts', 'utf8')
  ].join('\n');
  const plist = readFileSync('packaging/Info.plist', 'utf8');

  it('offers a focused three-format submenu without a HEIC output', () => {
    const targetFormat = extension.slice(
      extension.indexOf('private enum TargetFormat'),
      extension.indexOf('private enum FinderAction')
    );
    expect(targetFormat).toContain('case png');
    expect(targetFormat).toContain('case jpeg');
    expect(targetFormat).toContain('case webp');
    expect(targetFormat).not.toMatch(/\bheic\b|\bheif\b/i);
    expect(extension).toContain('convertItem.submenu = targetMenu');
    expect(extension).toContain('targetMenu.autoenablesItems = false');
    expect(extension).toContain('menuKind == .contextualMenuForItems');
    expect(extension).toContain('case imageConversion = "image-conversion"');
    expect(extension).toContain('item.tag = format.menuTag');
    expect(extension).toContain('menuPathsByFormat = pathsByFormat');
    expect(extension).not.toContain('item.representedObject');
    // The click callbacks use the snapshot taken while the menu was built, never
    // Finder's transient selection.
    const actionHandlers = extension.slice(
      extension.indexOf('@objc private func performSelectedAction'),
      extension.indexOf('private func selectedFiles')
    );
    expect(actionHandlers).toContain('@objc private func convertSelectedImages');
    expect(actionHandlers).not.toContain('selectedFiles()');
    expect(actionHandlers).not.toContain('selectedItemURLs');
    expect(launcher).toContain('payload.kind == "image-conversion"');
  });

  it('watches «/» and every mounted volume, also one mounted or gone later', () => {
    const watch = extension.slice(
      extension.indexOf('override init()'),
      extension.indexOf('override func menu(for menuKind')
    );
    expect(watch).toContain('mountedVolumeURLs(');
    expect(watch).toContain('.union([URL(fileURLWithPath: "/", isDirectory: true)])');
    for (const change of ['didMount', 'didUnmount', 'didRenameVolume']) {
      expect(watch).toContain(`NSWorkspace.${change}Notification`);
    }
    // Volume notifications come from the workspace's own centre, never the default one.
    expect(watch).toContain('NSWorkspace.shared.notificationCenter.addObserver(');
    expect(watch.match(/watchVolumes\(\)/gu)).toHaveLength(3);
  });

  it('puts every action under one Soty root, showing only what the whole selection allows', () => {
    expect(extension).toContain('rootItem.submenu = actionMenu');
    expect(extension).toContain('return variant.isEmpty ? "Soty" : variant');
    expect(extension).toContain('case compressTrim = "compress-trim"');
    // Video allows compress, compress-and-trim and transcription; audio only transcription;
    // a still image only conversion. A mixed selection gets the intersection.
    expect(extension).toContain('case .video: [.compress, .compressTrim, .transcription]');
    expect(extension).toContain('case .audio: [.transcription]');
    expect(extension).toContain('case .staticImage: [.imageConversion]');
    expect(extension).toContain('actions.formIntersection(kind.actions)');
    expect(extension).toContain('contentType.conforms(to: .movie)');
    expect(extension).toContain('contentType.conforms(to: .audio)');
    expect(extension).toContain('!contentType.conforms(to: .gif)');
    expect(extension).toContain('urls.count <= maximumSelectionCount');
    // Order: compress, compress-and-trim, convert, transcribe. No separator: Finder draws
    // one from an extension as an empty row.
    const menuBody = extension.slice(
      extension.indexOf('override func menu(for menuKind'),
      extension.indexOf('private func mediaActionItem')
    );
    const steps = [
      '[FinderAction.compress, .compressTrim]',
      'conversionItem(for: selection.urls)',
      'mediaActionItem(.transcription)'
    ].map(step => menuBody.indexOf(step));
    expect(steps.every(index => index >= 0)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    expect(extension).not.toContain('.separator()');

    for (const [file, titles] of [
      [
        'packaging/FinderExtension/uk.lproj/Localizable.strings',
        ['"Стиснути"', '"Стиснути й обрізати"', '"Конвертувати"', '"Транскрибувати"']
      ],
      [
        'packaging/FinderExtension/en.lproj/Localizable.strings',
        ['"Compress"', '"Compress and trim"', '"Convert"', '"Transcribe"']
      ]
    ] as const) {
      const strings = readFileSync(file, 'utf8');
      for (const key of ['compress', 'compress_trim', 'convert', 'transcribe']) {
        expect(strings).toContain(`"${key}" = `);
      }
      for (const title of titles) expect(strings).toContain(title);
    }
  });

  it('forwards every Finder kind to /native/actions and watches the activity feed', () => {
    const bridge = launcher.slice(
      launcher.indexOf('@objc func performFinderAction'),
      launcher.indexOf('private func forgetFinderItem')
    );
    for (const kind of ['transcription', 'compress', 'compress-trim', 'image-conversion']) {
      expect(launcher).toContain(`"${kind}"`);
    }
    expect(bridge).toContain('finderActionKinds.contains(payload.kind)');
    // A format only rides along with image conversion.
    expect(bridge).toContain('? ["png", "jpeg", "webp"].contains(payload.format ?? "")');
    expect(bridge).toContain(': payload.format == nil');
    expect(bridge).toContain('nativeFinderRequest("native/actions", method: "POST"');
    expect(bridge).toContain('legacy ? "native/media-actions" : "native/activity"');
    // An Agent older than /native/actions (mid-update) still converts images the old way.
    expect(bridge).toContain('status == 404, action.kind == "image-conversion"');
    expect(bridge).toContain('"native/media-actions/images/convert"');
    // Refusals are said, never swallowed: 400, 409 and 501 each have their own words.
    const rejection = launcher.slice(
      launcher.indexOf('private func finderRejectionMessage'),
      launcher.indexOf('// Native startup evidence')
    );
    for (const status of ['case 400:', 'case 404:', 'case 409:', 'case 501:']) {
      expect(rejection).toContain(status);
    }
    expect(bridge).toContain('case "completed", "skipped", "cancelled":');
    expect(bridge).toContain('case "failed":');
    expect(bridge).toContain('showFinderActionFailure(');
    // Long work is not a timeout: only silence counts against the limit.
    expect(bridge).toContain('finderPollStalls = moved ? 0 : finderPollStalls + 1');
    expect(launcher).toContain('"Enable Finder Actions…"');
    expect(launcher).not.toContain('Finder Conversion');
  });

  it('uses a private authenticated service bridge instead of exposing filesystem writes', () => {
    expect(plist).toContain('<string>com.wishly.finder-action</string>');
    expect(plist).toContain('<string>Soty Finder Action</string>');
    expect(launcher).toContain('"AGENT_NATIVE_TOKEN": nativeToken');
    expect(launcher).toContain('"X-Wishly-Native-Token"');
    expect(agent).toContain("admittedUnder(request, '/native/')");
    expect(agent).toContain("'/native/media-actions/images/convert'");
    expect(agent).toContain("app.get('/native/media-actions'");
    expect(agent).toContain("'/native/media-actions/:id'");
    for (const key of [
      'NSDesktopFolderUsageDescription',
      'NSDocumentsFolderUsageDescription',
      'NSDownloadsFolderUsageDescription',
      'NSNetworkVolumesUsageDescription',
      'NSRemovableVolumesUsageDescription'
    ]) {
      expect(plist).toContain(`<key>${key}</key>`);
    }
  });

  it('packages an isolated Finder extension in both app variants', () => {
    const production = readFileSync('scripts/package-mac.sh', 'utf8');
    const development = readFileSync('scripts/package-dev-mac.sh', 'utf8');
    for (const script of [production, development]) {
      expect(script).toContain('scripts/build-finder-extension.sh');
      expect(script).toContain('scripts/compile-native-launcher.sh');
      expect(script).toContain('"$swift_target" "$app" "$arch"');
      expect(script).toContain('scripts/lib/macos-target.mjs swift');
      // 048: both variants sign through the chain, which gives the extension its own
      // sandbox entitlements file instead of whatever the build left on it.
      expect(script).toContain('scripts/sign-mac-app.sh');
    }
    const compiler = readFileSync('scripts/compile-native-launcher.sh', 'utf8');
    expect(compiler).toContain('-framework FinderSync');
    expect(compiler).toContain('-target "$target"');
    // An ad-hoc hardened launcher cannot load a separately signed Sparkle; a strong
    // link aborted the packaged beta in dyld before it could start (1.5.0 beta_verify).
    expect(compiler).toContain('-Xlinker -weak_framework -Xlinker Sparkle');
    expect(compiler).not.toMatch(/-framework Sparkle\b/u);
    const chain = readFileSync('scripts/sign-mac-app.sh', 'utf8');
    expect(chain).toContain('packaging/FinderExtension/FinderExtension.entitlements');
    expect(chain).toContain('*.finder-extension');
    // The extension id is the app's bundle id plus a suffix, and the bundle id
    // comes from the shared profile — which is what keeps the two variants'
    // extensions from ever claiming the same identity.
    expect(PRODUCTION_PROFILE.bundleId).toBe('local.video.compressor.test');
    expect(DEV_PROFILE.bundleId).toBe('com.wishly.dev');
    expect(PRODUCTION_PROFILE.bundleId).not.toBe(DEV_PROFILE.bundleId);
    for (const script of [production, development]) {
      expect(script).toContain('"$bundle_id.finder-extension"');
    }
    expect(development).toContain('Soty Dev Finder Action');
    expect(development).toContain('— Soty Dev');
    expect(development).toContain('Contents/MacOS/SotyDevAgent');
  });

  it('offers nothing in the folder of a space, where the result would go to everybody', () => {
    const selected = extension.slice(extension.indexOf('private func selectedFiles'));
    expect(selected).toContain('if selected.contains(where: OurPlace.holds) { return nil }');
    expect(selected.indexOf('OurPlace.holds')).toBeLessThan(
      selected.indexOf('selectedFileKind(url)')
    );
    expect(readFileSync('scripts/build-finder-extension.sh', 'utf8')).toContain(
      '"$generated_source" packaging/FolderProvider/Core/OurPlace.swift'
    );
  });

  it('marks the Soty root with the «Обідок» template from the extension bundle', () => {
    expect(extension).toContain('rootItem.image = rootMenuImage()');
    expect(extension).toContain('Bundle.main.image(forResource: "SotyMenuTemplate")');
    expect(extension).toContain('image.isTemplate = true');
    // The template flag is lost on the way into Finder, so the pixels carry the theme's
    // colour, read afresh at every opening.
    expect(extension).toContain('forKey: "AppleInterfaceStyle") == "Dark"');
    expect(extension).toContain('canvas.fill(using: .sourceIn)');
    expect(extension).toContain('.map(menuIcon)');
    expect(extension).not.toMatch(/^(?:private )?(?:let|var) \w*Image/mu);
    const build = readFileSync('scripts/build-finder-extension.sh', 'utf8');
    expect(build).toContain('packaging/FinderExtension/Resources/SotyMenuTemplate.png');
    expect(build).toContain('packaging/FinderExtension/Resources/SotyMenuTemplate@2x.png');
    // Copied before the extension is signed, so the seal covers them.
    expect(build.indexOf('SotyMenuTemplate@2x.png')).toBeLessThan(build.indexOf('codesign'));
    // A 16 pt menu image: 16 px for 1x and 32 px for 2x, RGBA so alpha carries the mark.
    for (const [file, side] of [
      ['packaging/FinderExtension/Resources/SotyMenuTemplate.png', 16],
      ['packaging/FinderExtension/Resources/SotyMenuTemplate@2x.png', 32]
    ] as const) {
      const png = readFileSync(file);
      expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
      expect(png.readUInt32BE(16)).toBe(side);
      expect(png.readUInt32BE(20)).toBe(side);
      expect(png[25]).toBe(6);
    }
    // Rendered by the launcher's own renderer, not drawn a second time.
    const render = readFileSync('scripts/render-obidok-icons.sh', 'utf8');
    expect(render).toContain('packaging/MenuBar/ObidokIcon.swift');
  });

  it('advertises the native capability for future media-action expansion', () => {
    expect(AGENT_CAPABILITIES).toContain('finder-image-conversion');
  });
});
