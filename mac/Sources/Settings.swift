import Foundation

/// The settings, kept in the app's defaults. The pages get them as JSON, and send back one change at a time.
enum Settings {
    private static let defaults: [String: Any] = [
        "theme": "system",
        "textSize": "medium",
        "lineWidth": "medium",
        "autosave": false,
        "spelling": true,
        "wordCount": false,
    ]

    private static func key(_ name: String) -> String { "setting." + name }

    static func register() {
        var registered: [String: Any] = [:]
        for (name, value) in defaults { registered[key(name)] = value }
        UserDefaults.standard.register(defaults: registered)
    }

    /// Keeps a change a page asked for, if it names a setting and has that setting's kind of value.
    static func set(_ name: String, _ value: Any) {
        guard let standard = defaults[name] else { return }
        if standard is Bool, let flag = value as? Bool {
            UserDefaults.standard.set(flag, forKey: key(name))
        } else if standard is String, let word = value as? String {
            UserDefaults.standard.set(word, forKey: key(name))
        }
    }

    static var json: String {
        var all: [String: Any] = [:]
        for name in defaults.keys { all[name] = UserDefaults.standard.object(forKey: key(name)) }
        guard let data = try? JSONSerialization.data(withJSONObject: all), let text = String(data: data, encoding: .utf8) else { return "{}" }
        return text
    }

    static var theme: String { UserDefaults.standard.string(forKey: key("theme")) ?? "system" }
    static var autosave: Bool { UserDefaults.standard.bool(forKey: key("autosave")) }
}
