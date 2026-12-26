import Foundation

// The phone and the Mac update separately, so either one can be older than the other. A field that is missing, has
// another type or holds a word this version doesn't know becomes a default, and a broken item in a list is skipped:
// one surprise in the answer must never blank a whole widget.
extension KeyedDecodingContainer {
    func text(_ key: Key, or fallback: String = "") -> String {
        optionalText(key) ?? fallback
    }

    func optionalText(_ key: Key) -> String? {
        guard let value = try? decodeIfPresent(String.self, forKey: key) else { return nil }
        return value
    }

    func number(_ key: Key) -> Double {
        optionalNumber(key) ?? 0
    }

    func optionalNumber(_ key: Key) -> Double? {
        guard let value = try? decodeIfPresent(Double.self, forKey: key) else { return nil }
        return value
    }

    /// A count to show: never negative, and small enough that no nonsense number can crash the conversion.
    func count(_ key: Key) -> Int {
        Int(min(max(number(key), 0), 1_000_000))
    }

    func flag(_ key: Key) -> Bool {
        guard let value = try? decodeIfPresent(Bool.self, forKey: key) else { return false }
        return value
    }

    func optional<T: Decodable>(_ key: Key, as type: T.Type = T.self) -> T? {
        guard let value = try? decodeIfPresent(T.self, forKey: key) else { return nil }
        return value
    }

    /// The items that decode; the others are left out.
    func list<T: Decodable>(_ key: Key, of type: T.Type = T.self) -> [T] {
        guard let items = try? decodeIfPresent([Loose<T>].self, forKey: key) else { return [] }
        return items.compactMap(\.value)
    }
}

/// One item of a list that is allowed to be broken.
struct Loose<T: Decodable>: Decodable {
    let value: T?

    init(from decoder: Decoder) throws {
        value = try? T(from: decoder)
    }
}

/// Milliseconds since 1970, the way every time in the API is written.
func dateFromMilliseconds(_ ms: Double) -> Date {
    Date(timeIntervalSince1970: ms / 1000)
}
