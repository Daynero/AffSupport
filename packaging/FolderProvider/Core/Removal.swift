import Foundation

/// How something leaves the folder on this computer. The system has a call of its own for each way, and what brings
/// a file back after one of them does not after the other.
enum Removal: String, Codable, CaseIterable {
  /// Into the trash of the Mac: the system moves the file there first and then calls `modifyItem`.
  case trash
  /// `rm`, or a program that erases: `deleteItem`.
  case erase

  enum Return: Equatable {
    /// The row as it was, in its old folder, and no error.
    case oldItem
    /// `NSFileProviderError.deletionRejected` with that row.
    case rejection
  }

  /// When the server has refused, or the person has pressed «Повернути». Measured on a real folder:
  ///
  /// - after the trash any error leaves the file in the trash, and the system repeats the call without an end;
  /// - after `rm` only the rejection brings it back, in about two seconds;
  /// - `excludedFromSync` is quick and wrong: the file comes back and is never synchronized again.
  ///
  /// A right that is missing in the capabilities stops the trash and does not stop `rm`, so the capabilities decide
  /// nothing here: the server is asked, and its answer is what counts.
  var comesBack: Return {
    switch self {
    case .trash: return .oldItem
    case .erase: return .rejection
    }
  }
}
