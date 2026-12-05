import AppKit
import UniformTypeIdentifiers
import WebKit

/// The whole app: one window with the editor's page in it, the one file that is open, the menus, and the
/// settings window.
final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandler {
    private var window: NSWindow?
    private var web: DropWebView?
    private var settingsWindow: NSWindow?
    private var settingsWeb: WKWebView?
    private var files: WebFiles?

    /// The file that is open, or nil for one not saved yet (or when nothing is open).
    private var fileURL: URL?
    /// Whether a file, saved or not, is showing; false on the "Nothing open" page.
    private var isOpen = false
    private var edited = false {
        didSet { window?.isDocumentEdited = edited }
    }
    /// What the file held when it was last read or written here, to tell the app's own saves from changes
    /// made elsewhere.
    private var onDisk: String?
    /// Whether the editor's page has loaded, and a file that was asked for before it had.
    private var ready = false
    private var waiting: URL?
    private var saveTimer: Timer?
    private var watcher: DispatchSourceFileSystemObject?
    /// Looks for the file again while it is not where it was, since there is nothing to watch then.
    private var lookTimer: Timer?

    private let markdown = UTType("net.daringfireball.markdown") ?? UTType(filenameExtension: "md") ?? .plainText

    /// The page's background, so the window is that colour before the page has drawn and around its title.
    /// These two are tofu's --t-bg, light and dark.
    private let pageColor = NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
            ? NSColor(srgbRed: 0x1c / 255, green: 0x1c / 255, blue: 0x1e / 255, alpha: 1)
            : .white
    }

    // MARK: Starting

    func applicationDidFinishLaunching(_ notification: Notification) {
        Settings.register()
        applyTheme()
        NSApp.mainMenu = makeMenu()

        let pages = Bundle.main.resourceURL!.appendingPathComponent("web")
        let files = WebFiles(root: pages)
        self.files = files

        let web = DropWebView(frame: .zero, configuration: configuration(files))
        web.setValue(false, forKey: "drawsBackground")
        web.onDrop = { [weak self] url in self?.open(url) }
        web.onDrag = { [weak self] over in self?.run("doc.dragging(over)", ["over": over]) }
        self.web = web

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 960, height: 720),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "doc"
        window.titlebarAppearsTransparent = true
        window.backgroundColor = pageColor
        window.minSize = NSSize(width: 420, height: 320)
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentView = web
        window.addTitlebarAccessoryViewController(gear())
        window.center()
        window.setFrameAutosaveName("doc")
        window.makeKeyAndOrderFront(nil)
        self.window = window

        // A file named on the command line: `doc notes.md`.
        if waiting == nil, let path = CommandLine.arguments.dropFirst().first(where: { !$0.hasPrefix("-") }) {
            waiting = URL(fileURLWithPath: path)
        }

        web.load(URLRequest(url: URL(string: "\(WebFiles.scheme)://app/index.html")!))
        NSApp.activate(ignoringOtherApps: true)
    }

    private func configuration(_ files: WebFiles) -> WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(files, forURLScheme: WebFiles.scheme)
        configuration.userContentController.add(self, name: "doc")
        // The page reads its settings as it starts, so it is never drawn with the wrong ones.
        let settings = WKUserScript(source: "window.docSettings = \(Settings.json);", injectionTime: .atDocumentStart, forMainFrameOnly: true)
        configuration.userContentController.addUserScript(settings)
        return configuration
    }

    /// The one button in the window: the gear at the end of the title bar, which opens the settings.
    private func gear() -> NSTitlebarAccessoryViewController {
        let image = NSImage(systemSymbolName: "gearshape", accessibilityDescription: "Settings") ?? NSImage()
        let button = NSButton(image: image, target: self, action: #selector(showSettings))
        button.isBordered = false
        button.contentTintColor = .secondaryLabelColor
        button.toolTip = "Settings"
        button.frame = NSRect(x: 0, y: 0, width: 36, height: 28)
        let accessory = NSTitlebarAccessoryViewController()
        accessory.view = button
        accessory.layoutAttribute = .trailing
        return accessory
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        guard let url = urls.first else { return }
        if ready { open(url) } else { waiting = url }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    // MARK: Talking to the pages

    private func run(_ script: String, _ arguments: [String: Any] = [:], then: ((Any?) -> Void)? = nil) {
        web?.callAsyncJavaScript(script, arguments: arguments, in: nil, in: .page) { result in
            switch result {
            case .success(let value): then?(value)
            case .failure: then?(nil)
            }
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }

        if message.webView === settingsWeb {
            switch type {
            case "set":
                guard let key = body["key"] as? String, let value = body["value"] else { return }
                Settings.set(key, value)
                applyTheme()
                run("doc.apply(JSON.parse(settings))", ["settings": Settings.json])
            case "makeDefault":
                makeDefault()
            default:
                break
            }
            return
        }

        switch type {
        case "ready":
            ready = true
            if let url = waiting {
                waiting = nil
                open(url)
            }
        case "change":
            edited = true
            scheduleSave()
        case "reload":
            reloadFromDisk()
        case "keep":
            keepMine()
        case "new":
            // The page has already started an empty file, from its "Nothing open" page.
            show(nil)
        case "open":
            chooseFile()
        case "url":
            if let href = body["href"] as? String, let url = URL(string: href), ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") {
                NSWorkspace.shared.open(url)
            }
        default:
            break
        }
    }

    // MARK: The one file

    /// Notes which file is showing: its name in the title bar, and a watch on it for changes made elsewhere.
    private func show(_ url: URL?) {
        fileURL = url
        isOpen = true
        edited = false
        window?.title = url?.lastPathComponent ?? "Untitled"
        window?.representedURL = url
        watch()
    }

    /// Opens a file in place of the one that is open, once that one's changes are saved or let go.
    private func open(_ url: URL) {
        settle { [weak self] in
            guard let self else { return }
            do {
                let text = try String(contentsOf: url, encoding: .utf8)
                self.onDisk = text
                self.show(url)
                NSDocumentController.shared.noteNewRecentDocumentURL(url)
                self.run("doc.open(text, pictures)", ["text": text, "pictures": WebFiles.pictureBase(for: url.deletingLastPathComponent())])
                self.window?.makeKeyAndOrderFront(nil)
            } catch {
                NSAlert(error: error).runModal()
            }
        }
    }

    private enum Unsaved {
        case save, discard, cancel
    }

    /// What to do with changes that are not saved: saved without asking if the file is saved automatically,
    /// and otherwise whatever the person answers.
    private func askAboutUnsaved() -> Unsaved {
        if fileURL != nil && Settings.autosave { return .save }
        let alert = NSAlert()
        alert.messageText = "Do you want to save the changes to \(fileURL?.lastPathComponent ?? "this new file")?"
        alert.informativeText = "Your changes will be lost if you don't save them."
        alert.addButton(withTitle: "Save")
        alert.addButton(withTitle: "Don't Save")
        alert.addButton(withTitle: "Cancel")
        switch alert.runModal() {
        case .alertFirstButtonReturn: return .save
        case .alertSecondButtonReturn: return .discard
        default: return .cancel
        }
    }

    /// Runs `then` once the open file has no unsaved changes: at once if it has none, and otherwise after they
    /// are saved or the person lets them go. If the person backs out, `then` does not run.
    private func settle(_ then: @escaping () -> Void) {
        saveTimer?.invalidate()
        guard edited else {
            then()
            return
        }
        switch askAboutUnsaved() {
        case .save:
            save { saved in
                if saved { then() }
            }
        case .discard:
            edited = false
            then()
        case .cancel:
            break
        }
    }

    private func scheduleSave() {
        saveTimer?.invalidate()
        guard Settings.autosave, fileURL != nil else { return }
        saveTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: false) { [weak self] _ in self?.save(quiet: true) }
    }

    /// Writes the file, first asking where if it has never been saved (or if `asking` is true: Save As).
    /// Changes made to the file elsewhere are never written over without a word: the person is asked first, or,
    /// when the save is one nobody asked for (`quiet`: saving automatically), nothing is written and the
    /// banner says why.
    private func save(asking: Bool = false, quiet: Bool = false, then: ((Bool) -> Void)? = nil) {
        saveTimer?.invalidate()
        guard isOpen else {
            then?(true)
            return
        }
        var target = fileURL
        if target == nil || asking {
            let panel = NSSavePanel()
            panel.allowedContentTypes = [markdown]
            panel.nameFieldStringValue = fileURL?.lastPathComponent ?? "Untitled.md"
            guard panel.runModal() == .OK, let chosen = panel.url else {
                then?(false)
                return
            }
            target = chosen
        }
        guard let url = target else {
            then?(false)
            return
        }
        run("return doc.text()") { [weak self] value in
            guard let self, let text = value as? String else {
                then?(false)
                return
            }
            // A place just chosen in the save panel has been asked about there.
            if !asking, url == self.fileURL, self.changedElsewhere(url, writing: text) {
                if quiet {
                    self.lookAtDisk()
                    then?(false)
                    return
                }
                switch self.askAboutOverwriting(url) {
                case .replace:
                    break
                case .saveAs:
                    self.save(asking: true, then: then)
                    return
                case .cancel:
                    self.lookAtDisk()
                    then?(false)
                    return
                }
            }
            do {
                // The words are written to a new file that then takes the old one's place, so a failure part
                // way through leaves the old file whole.
                try text.write(to: url, atomically: true, encoding: .utf8)
                self.onDisk = text
                self.run("doc.clearNotice()")
                if url != self.fileURL {
                    self.show(url)
                    NSDocumentController.shared.noteNewRecentDocumentURL(url)
                } else {
                    self.edited = false
                    self.watch()
                }
                then?(true)
            } catch {
                NSAlert(error: error).runModal()
                then?(false)
            }
        }
    }

    // MARK: Changes made elsewhere

    /// Whether the file holds something other than what was last read or written here, and other than what
    /// is about to be written. A file that is gone has nothing in it to lose.
    private func changedElsewhere(_ url: URL, writing text: String) -> Bool {
        guard let had = onDisk, FileManager.default.fileExists(atPath: url.path) else { return false }
        let now = try? String(contentsOf: url, encoding: .utf8)
        return now != had && now != text
    }

    private enum Overwrite {
        case replace, saveAs, cancel
    }

    private func askAboutOverwriting(_ url: URL) -> Overwrite {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "\u{201C}\(url.lastPathComponent)\u{201D} has changed on disk since doc last read it."
        alert.informativeText = "Saving here would replace those changes with yours. You can save yours as another file, or cancel and reload the file from the banner."
        alert.addButton(withTitle: "Save As\u{2026}")
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Replace").hasDestructiveAction = true
        switch alert.runModal() {
        case .alertFirstButtonReturn: return .saveAs
        case .alertThirdButtonReturn: return .replace
        default: return .cancel
        }
    }

    /// Watches the open file, to notice changes another app makes to it.
    private func watch() {
        watcher?.cancel()
        watcher = nil
        lookTimer?.invalidate()
        lookTimer = nil
        guard let url = fileURL else { return }
        let descriptor = Darwin.open(url.path, O_EVTONLY)
        guard descriptor >= 0 else {
            // Nothing is there to watch. Look again now and then, in case it comes back.
            lookTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
                guard let self, let url = self.fileURL, FileManager.default.fileExists(atPath: url.path) else { return }
                self.watch()
                self.lookAtDisk()
            }
            return
        }
        let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: descriptor, eventMask: [.write, .delete, .rename], queue: .main)
        source.setEventHandler { [weak self] in self?.changedOnDisk() }
        source.setCancelHandler { Darwin.close(descriptor) }
        source.resume()
        watcher = source
    }

    private func changedOnDisk() {
        // Many apps save by putting a new file in the old one's place, so look a moment later, by name.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
            guard let self, self.fileURL != nil else { return }
            self.watch()
            self.lookAtDisk()
        }
    }

    /// Compares the file with what was last read or written here, and puts up the banner when they differ (or
    /// when the file is gone), and takes it down when they do not. Nothing in the editor is changed: the
    /// person answers the banner.
    private func lookAtDisk() {
        guard let url = fileURL else { return }
        guard FileManager.default.fileExists(atPath: url.path) else {
            run("doc.goneFromDisk()")
            return
        }
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { return }
        guard text != onDisk else {
            run("doc.clearNotice()")
            return
        }
        run("return doc.changedOnDisk(text, unsaved)", ["text": text, "unsaved": edited]) { [weak self] differs in
            // The file holds the very words in the editor: there is nothing to tell, and nothing to save.
            guard let self, (differs as? Bool) == false, url == self.fileURL else { return }
            self.saveTimer?.invalidate()
            self.onDisk = text
            self.edited = false
        }
    }

    /// The banner's "Reload": the file's words take the place of the ones in the editor.
    private func reloadFromDisk() {
        guard let url = fileURL else { return }
        do {
            let text = try String(contentsOf: url, encoding: .utf8)
            saveTimer?.invalidate()
            onDisk = text
            edited = false
            run("doc.reload(text); doc.clearNotice()", ["text": text])
        } catch {
            NSAlert(error: error).runModal()
            lookAtDisk()
        }
    }

    /// The banner's "Keep mine": the words in the editor stay, and the next save puts them in the file in
    /// place of what is there now, which the person has been told about.
    private func keepMine() {
        guard let url = fileURL, FileManager.default.fileExists(atPath: url.path) else { return }
        onDisk = try? String(contentsOf: url, encoding: .utf8)
        edited = true
        scheduleSave()
    }

    // MARK: Menus

    private func item(_ title: String, _ action: Selector?, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.keyEquivalentModifierMask = modifiers
        if let action, responds(to: action) { item.target = self }
        return item
    }

    private func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenuItem {
        let menu = NSMenu(title: title)
        for item in items { menu.addItem(item) }
        let holder = NSMenuItem()
        holder.submenu = menu
        return holder
    }

    private func makeMenu() -> NSMenu {
        let main = NSMenu()
        main.addItem(menu("doc", [
            item("About doc", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            .separator(),
            item("Settings…", #selector(showSettings), ","),
            .separator(),
            item("Hide doc", #selector(NSApplication.hide(_:)), "h"),
            item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            .separator(),
            item("Quit doc", #selector(NSApplication.terminate(_:)), "q"),
        ]))
        main.addItem(menu("File", [
            item("New", #selector(newFile), "n"),
            item("Open…", #selector(chooseFile), "o"),
            .separator(),
            item("Save", #selector(saveFile), "s"),
            item("Save As…", #selector(saveFileAs), "s", [.command, .shift]),
            .separator(),
            item("Close", #selector(closeFile), "w"),
        ]))
        main.addItem(menu("Edit", [
            item("Undo", #selector(undoEdit), "z"),
            item("Redo", #selector(redoEdit), "z", [.command, .shift]),
            .separator(),
            item("Cut", #selector(NSText.cut(_:)), "x"),
            item("Copy", #selector(NSText.copy(_:)), "c"),
            item("Paste", #selector(NSText.paste(_:)), "v"),
            item("Select All", #selector(NSText.selectAll(_:)), "a"),
            .separator(),
            item("Find…", #selector(find), "f"),
        ]))
        let windowMenu = menu("Window", [
            item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("Zoom", #selector(NSWindow.performZoom(_:))),
        ])
        main.addItem(windowMenu)
        NSApp.windowsMenu = windowMenu.submenu
        return main
    }

    @objc private func newFile() {
        settle { [weak self] in
            self?.onDisk = nil
            self?.show(nil)
            self?.run("doc.open('', '')")
            self?.window?.makeKeyAndOrderFront(nil)
        }
    }

    @objc private func chooseFile() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [markdown, .plainText]
        panel.allowsMultipleSelection = false
        if panel.runModal() == .OK, let url = panel.url { open(url) }
    }

    @objc private func saveFile() { save() }

    @objc private func saveFileAs() { save(asking: true) }

    /// Closes the file and goes back to the "Nothing open" page; with nothing open, closes the window.
    @objc private func closeFile() {
        guard isOpen else {
            window?.performClose(nil)
            return
        }
        settle { [weak self] in
            guard let self else { return }
            self.fileURL = nil
            self.isOpen = false
            self.edited = false
            self.onDisk = nil
            self.watch()
            self.window?.title = "doc"
            self.window?.representedURL = nil
            self.run("doc.close()")
        }
    }

    @objc private func undoEdit() { run("doc.undo()") }

    @objc private func redoEdit() { run("doc.redo()") }

    @objc private func find() { run("doc.find()") }

    // MARK: Closing and quitting

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard sender === window, edited else { return true }
        // The window closes a moment later, once this question to it has been answered with "not yet".
        settle { [weak self] in
            DispatchQueue.main.async { self?.window?.close() }
        }
        return false
    }

    /// Quitting with changes that are not saved asks first: Save, Don't Save, or Cancel (which stays open).
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        saveTimer?.invalidate()
        guard edited else { return .terminateNow }
        switch askAboutUnsaved() {
        case .discard:
            return .terminateNow
        case .cancel:
            return .terminateCancel
        case .save:
            // Saving takes a moment (the words come from the page), so the answer follows: quit if it was
            // saved, stay open if it was not.
            save { saved in
                DispatchQueue.main.async { NSApp.reply(toApplicationShouldTerminate: saved) }
            }
            return .terminateLater
        }
    }

    // MARK: Settings

    private func applyTheme() {
        switch Settings.theme {
        case "light": NSApp.appearance = NSAppearance(named: .aqua)
        case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
        default: NSApp.appearance = nil
        }
    }

    @objc private func showSettings() {
        if let settingsWindow {
            settingsWindow.makeKeyAndOrderFront(nil)
            return
        }
        guard let files else { return }
        let web = WKWebView(frame: .zero, configuration: configuration(files))
        web.setValue(false, forKey: "drawsBackground")
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 560, height: 540),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.title = "Settings"
        window.titlebarAppearsTransparent = true
        window.backgroundColor = pageColor
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentView = web
        window.center()
        web.load(URLRequest(url: URL(string: "\(WebFiles.scheme)://app/settings.html")!))
        settingsWeb = web
        settingsWindow = window
        window.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) {
        // The settings window is made again each time it is opened, so it always starts from what is kept.
        if (notification.object as? NSWindow) === settingsWindow {
            settingsWeb?.configuration.userContentController.removeScriptMessageHandler(forName: "doc")
            settingsWeb = nil
            settingsWindow = nil
        } else if (notification.object as? NSWindow) === window {
            // The window is the app: closing it quits, even if the settings window is still open.
            NSApp.terminate(nil)
        }
    }

    /// Makes doc the app that opens markdown files from the Finder.
    private func makeDefault() {
        NSWorkspace.shared.setDefaultApplication(at: Bundle.main.bundleURL, toOpen: markdown) { error in
            DispatchQueue.main.async {
                let alert = NSAlert()
                if let error {
                    alert.messageText = "doc could not be made the default"
                    alert.informativeText = error.localizedDescription
                } else {
                    alert.messageText = "Markdown files now open with doc"
                }
                alert.runModal()
            }
        }
    }
}
