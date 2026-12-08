import Foundation

/// The runner's steps as the owner reads them.
///
/// The ids are `STEP_IDS` in `scripts/lib/release/steps.mjs` (`StepCatalogTests`
/// fails when the two drift apart). The order is the runner's from relspeed
/// on, where the Windows check comes before the Mac build; a run shows its
/// steps in the order it started them, so a run in the older order reads
/// right too. A step the runner gains before this table does is still shown,
/// as "Додатковий етап", never dropped.
public struct StepInfo: Equatable {
  public let id: String
  /// What is happening, in words the owner uses: no step ids, no tool names.
  public let title: String
  /// How long the step usually takes when nothing goes wrong, in seconds:
  /// the median of successful runs in releases 1.6.0–1.8.1 (n = 8–18 a step,
  /// Windows runs that adopted a finished CI run left out). The fallback for
  /// ETA until the runner root holds enough history of its own.
  public let typicalSeconds: Double
  /// Slower than nine runs in ten (p90 of the same releases): past this,
  /// with a margin, the step is reported as taking longer than usual.
  public let slowSeconds: Double
  /// How hard the step works this Mac, judged from what it runs (CPU/RAM per
  /// step was never recorded): `low` is waiting on GitHub, Apple or a server.
  public let mac: MacLoad
  /// A milestone the owner is told about when it is done, or nil.
  public let milestone: String?
}

public enum MacLoad: String, Equatable {
  case high, medium, low
}

public enum StepCatalog {
  public static let steps: [StepInfo] = [
    StepInfo(id: "preflight", title: "Перевірка перед стартом", typicalSeconds: 18, slowSeconds: 27, mac: .low, milestone: nil),
    StepInfo(id: "prepare", title: "Підготовка коду", typicalSeconds: 3, slowSeconds: 9, mac: .low, milestone: nil),
    StepInfo(id: "candidate_gate", title: "Швидкі тести", typicalSeconds: 92, slowSeconds: 187, mac: .high, milestone: nil),
    StepInfo(id: "beta_package", title: "Збірка бети", typicalSeconds: 485, slowSeconds: 1052, mac: .high, milestone: nil),
    StepInfo(id: "beta_verify", title: "Перевірка бети", typicalSeconds: 84, slowSeconds: 508, mac: .medium, milestone: "Бету зібрано й перевірено"),
    StepInfo(id: "backend_beta", title: "Репетиція змін сервера", typicalSeconds: 5, slowSeconds: 11, mac: .medium, milestone: nil),
    StepInfo(id: "readiness", title: "Готовність до випуску", typicalSeconds: 6, slowSeconds: 36, mac: .low, milestone: nil),
    StepInfo(id: "windows_smoke", title: "Перевірка Windows", typicalSeconds: 3106, slowSeconds: 3638, mac: .low, milestone: "Windows перевірено"),
    StepInfo(id: "macos_package", title: "Збірка для Mac", typicalSeconds: 1341, slowSeconds: 2148, mac: .high, milestone: "Збірки для Mac готові й підписані"),
    StepInfo(id: "publish", title: "Публікація збірок", typicalSeconds: 3324, slowSeconds: 4118, mac: .low, milestone: "Збірки опубліковано"),
    StepInfo(id: "manifest", title: "Оновлення для застосунків", typicalSeconds: 72, slowSeconds: 143, mac: .low, milestone: nil),
    StepInfo(id: "manifest_beta_verify", title: "Перевірка оновлення на беті", typicalSeconds: 69, slowSeconds: 135, mac: .medium, milestone: nil),
    StepInfo(id: "backend_apply", title: "Зміни сервера", typicalSeconds: 149, slowSeconds: 164, mac: .low, milestone: nil),
    StepInfo(id: "deploy", title: "Викладка сайту", typicalSeconds: 202, slowSeconds: 273, mac: .high, milestone: nil),
    StepInfo(id: "live_verify", title: "Перевірка на next", typicalSeconds: 51, slowSeconds: 131, mac: .low, milestone: nil)
  ]

  public static var order: [String] { steps.map(\.id) }

  public static func info(_ id: String) -> StepInfo {
    steps.first { $0.id == id }
      ?? StepInfo(id: id, title: "Додатковий етап", typicalSeconds: 300, slowSeconds: 900, mac: .medium, milestone: nil)
  }

  /// The overnight verdict comes when this step is done (runners that give one).
  public static let verdictAfter = "windows_smoke"

  /// Steps that sit watching a remote build: a quiet journal is normal there
  /// for most of an hour, so only the worker's heartbeat says whether it is alive.
  public static let remoteSteps: Set<String> = ["windows_smoke", "macos_package", "publish"]

  /// The cloud builds that start with the run and finish a step later on.
  public static let cloudLanes: [String: String] = ["windows-ci": "windows_smoke", "macos-ci": "macos_package"]

  /// What a laned step still does on this Mac once its cloud build is ready:
  /// for the Mac, signing, Apple's notarization and the DMG of both
  /// architectures. 25 min: Severus's rehearsal after his speed-up (b43bebde,
  /// 651 s on the LaCie path without notarization) plus what the first real
  /// run spent on Apple (4 waits, 472 s) and on sealing and archiving the
  /// signed builds (390 s; trustproof-1796686887). Learned from runs from the
  /// first one on.
  public static let laneTailSeconds: [String: Double] = ["macos_package": 1500]

  /// What the internal disk saves of that tail against the release folder on
  /// LaCie (Severus, 3634e5a1, both architectures without Apple): download,
  /// signing, the DMG and its check take 207 s there against 651 s. Apple's
  /// waits do not depend on the disk; sealing and archiving on the internal
  /// disk are not measured yet and keep LaCie's time.
  public static let internalDiskSavesSeconds: [String: Double] = ["macos_package": 651 - 207]

  /// The tail before any run of it has been learned, on the given disk.
  public static func laneTail(_ stepId: String, on place: ScratchPlace) -> Double {
    let slow = laneTailSeconds[stepId] ?? 0
    return place == .internalDisk ? max(0, slow - (internalDiskSavesSeconds[stepId] ?? 0)) : slow
  }

  /// "Windows" or "Mac": what a remote step builds.
  public static func platform(_ stepId: String) -> String { stepId == "macos_package" ? "Mac" : "Windows" }
}
