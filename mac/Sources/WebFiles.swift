import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves the pages to the web views under the app's own scheme: doc://app/… is a file of the app's pages,
/// and doc://file/… is a picture on disk, for a markdown file that shows pictures kept beside it.
final class WebFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "doc"

    private let root: URL
    private let pictures: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "avif", "bmp", "tiff"]
    private let types: [String: String] = [
        "html": "text/html; charset=utf-8",
        "js": "text/javascript; charset=utf-8",
        "css": "text/css; charset=utf-8",
        "svg": "image/svg+xml",
        "json": "application/json",
        "woff2": "font/woff2",
    ]

    init(root: URL) {
        self.root = root.standardizedFileURL
    }

    /// The address of a folder's pictures, for the page to put before a picture's relative path.
    static func pictureBase(for folder: URL) -> String {
        let path = folder.path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? folder.path
        return "\(scheme)://file\(path)/"
    }

    private func file(for url: URL) -> URL? {
        switch url.host {
        case "app":
            let path = url.path.isEmpty || url.path == "/" ? "/index.html" : url.path
            let file = root.appendingPathComponent(path).standardizedFileURL
            return file.path.hasPrefix(root.path + "/") ? file : nil
        case "file":
            let file = URL(fileURLWithPath: url.path).standardizedFileURL
            return pictures.contains(file.pathExtension.lowercased()) ? file : nil
        default:
            return nil
        }
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, let file = file(for: url), let data = try? Data(contentsOf: file) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let ext = file.pathExtension.lowercased()
        let type = types[ext] ?? UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
        let headers = ["Content-Type": type, "Content-Length": String(data.count), "Cache-Control": "no-cache"]
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) else {
            task.didFailWithError(URLError(.badServerResponse))
            return
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

/// A web view that hands a text file dropped on it to the app, to open, instead of showing it itself.
final class DropWebView: WKWebView {
    var onDrop: ((URL) -> Void)?
    /// Told when a file doc can open comes over the window, and when it leaves or is dropped.
    var onDrag: ((Bool) -> Void)?
    private var over = false {
        didSet { if over != oldValue { onDrag?(over) } }
    }

    private func textFile(_ sender: NSDraggingInfo) -> URL? {
        let found = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])
        guard let url = found?.first as? URL else { return nil }
        if ["md", "markdown", "mdown", "txt", "text"].contains(url.pathExtension.lowercased()) { return url }
        return UTType(filenameExtension: url.pathExtension)?.conforms(to: .text) == true ? url : nil
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard textFile(sender) != nil else { return super.draggingEntered(sender) }
        over = true
        return .copy
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        textFile(sender) != nil ? .copy : super.draggingUpdated(sender)
    }

    /// A drag the web view was never told had come in is not one to tell it has left.
    override func draggingExited(_ sender: NSDraggingInfo?) {
        if over { over = false } else { super.draggingExited(sender) }
    }

    override func draggingEnded(_ sender: NSDraggingInfo) {
        over = false
        super.draggingEnded(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        over = false
        guard let url = textFile(sender) else { return super.performDragOperation(sender) }
        onDrop?(url)
        return true
    }
}
