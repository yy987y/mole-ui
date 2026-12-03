#!/bin/bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_NAME="Mole清理助手"
APP_PATH="/Applications/${APP_NAME}.app"
TMP_DIR="$(mktemp -d)"

cleanup() {
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

echo "1. 正在生成高清 macOS 应用图标..."
cat > "${TMP_DIR}/gen_icon.swift" <<'SWIFT'
import AppKit

let size = NSSize(width: 1024, height: 1024)
let image = NSImage(size: size)
image.lockFocus()

let rect = NSRect(origin: .zero, size: size)
let insetRect = rect.insetBy(dx: 76, dy: 76)
let cornerRadius: CGFloat = 210

let shadow = NSShadow()
shadow.shadowColor = NSColor(calibratedRed: 0.04, green: 0.35, blue: 0.55, alpha: 0.28)
shadow.shadowOffset = NSSize(width: 0, height: -18)
shadow.shadowBlurRadius = 34
shadow.set()

let bgPath = NSBezierPath(roundedRect: insetRect, xRadius: cornerRadius, yRadius: cornerRadius)
let gradient = NSGradient(
    starting: NSColor(calibratedRed: 0.055, green: 0.647, blue: 0.914, alpha: 1.0),
    ending: NSColor(calibratedRed: 0.063, green: 0.725, blue: 0.506, alpha: 1.0)
)!
gradient.draw(in: bgPath, angle: -45)

NSShadow().set()

let highlightPath = NSBezierPath(ovalIn: NSRect(x: 140, y: 540, width: 744, height: 420))
NSColor(calibratedWhite: 1.0, alpha: 0.14).setFill()
bgPath.addClip()
highlightPath.fill()

let font = NSFont.systemFont(ofSize: 490, weight: .heavy)
let attrs: [NSAttributedString.Key: Any] = [
    .font: font,
    .foregroundColor: NSColor.white,
]
let text = "M" as NSString
let textSize = text.size(withAttributes: attrs)
let textPoint = NSPoint(
    x: (size.width - textSize.width) / 2,
    y: (size.height - textSize.height) / 2 - 18
)
text.draw(at: textPoint, withAttributes: attrs)

func drawSparkle(center: NSPoint, radius: CGFloat, alpha: CGFloat) {
    let p = NSBezierPath()
    let inner = radius * 0.26
    p.move(to: NSPoint(x: center.x, y: center.y + radius))
    p.line(to: NSPoint(x: center.x + inner, y: center.y + inner))
    p.line(to: NSPoint(x: center.x + radius, y: center.y))
    p.line(to: NSPoint(x: center.x + inner, y: center.y - inner))
    p.line(to: NSPoint(x: center.x, y: center.y - radius))
    p.line(to: NSPoint(x: center.x - inner, y: center.y - inner))
    p.line(to: NSPoint(x: center.x - radius, y: center.y))
    p.line(to: NSPoint(x: center.x - inner, y: center.y + inner))
    p.close()
    NSColor(calibratedWhite: 1.0, alpha: alpha).setFill()
    p.fill()
}

drawSparkle(center: NSPoint(x: 755, y: 745), radius: 74, alpha: 0.95)
drawSparkle(center: NSPoint(x: 825, y: 650), radius: 34, alpha: 0.8)

image.unlockFocus()

let outPath = CommandLine.arguments[1]
if let tiff = image.tiffRepresentation,
   let rep = NSBitmapImageRep(data: tiff),
   let png = rep.representation(using: .png, properties: [:]) {
    try png.write(to: URL(fileURLWithPath: outPath))
}
SWIFT

swift "${TMP_DIR}/gen_icon.swift" "${TMP_DIR}/icon_1024.png"

ICONSET_DIR="${TMP_DIR}/AppIcon.iconset"
mkdir -p "${ICONSET_DIR}"
for sz in 16 32 128 256 512; do
  sips -z ${sz} ${sz} "${TMP_DIR}/icon_1024.png" --out "${ICONSET_DIR}/icon_${sz}x${sz}.png" >/dev/null
  sz2=$((sz * 2))
  sips -z ${sz2} ${sz2} "${TMP_DIR}/icon_1024.png" --out "${ICONSET_DIR}/icon_${sz}x${sz}@2x.png" >/dev/null
done
iconutil -c icns "${ICONSET_DIR}" -o "${TMP_DIR}/AppIcon.icns"

echo "2. 正在编译原生 macOS 桌面应用（Swift + WKWebView）..."
cat > "${TMP_DIR}/main.swift" <<'SWIFT'
import Cocoa
import WebKit

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate {
    var window: NSWindow!
    var webView: WKWebView!
    var activity: NSObjectProtocol?

    private let serverURL = URL(string: "http://127.0.0.1:47621")!
    private let healthURL = URL(string: "http://127.0.0.1:47621/api/health")!
    private let projectDir = "__PROJECT_DIR__"

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        activity = ProcessInfo.processInfo.beginActivity(
            options: [.userInitiatedAllowingIdleSystemSleep],
            reason: "Keep Mole UI responsive while cleaning"
        )
        setupMenu()
        setupWindow()
        ensureBackendAndLoad()
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag {
            window.makeKeyAndOrderFront(nil)
        }
        DispatchQueue.global(qos: .userInitiated).async {
            if !self.isServerAlive() {
                self.ensureBackendAndLoad()
            }
        }
        NSApp.activate(ignoringOtherApps: true)
        return true
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        // 点红叉隐藏窗口，点击 Dock 图标可秒速唤回；Cmd+Q 才彻底退出
        sender.orderOut(nil)
        return false
    }

    private func setupMenu() {
        let mainMenu = NSMenu()

        // 应用菜单
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "关于 Mole清理助手", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "在浏览器中打开", action: #selector(openInBrowser), keyEquivalent: "o")
        appMenu.addItem(NSMenuItem.separator())
        appMenu.addItem(withTitle: "退出 Mole清理助手", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu

        // 编辑菜单（支持复制/粘贴/全选）
        let editMenuItem = NSMenuItem()
        mainMenu.addItem(editMenuItem)
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu

        // 视图菜单（支持 Cmd+R 刷新）
        let viewMenuItem = NSMenuItem()
        mainMenu.addItem(viewMenuItem)
        let viewMenu = NSMenu(title: "视图")
        viewMenu.addItem(withTitle: "刷新界面", action: #selector(reloadPage), keyEquivalent: "r")
        viewMenuItem.submenu = viewMenu

        NSApp.mainMenu = mainMenu
    }

    private func setupWindow() {
        let rect = NSRect(x: 0, y: 0, width: 1120, height: 760)
        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "Mole 清理助手"
        window.minSize = NSSize(width: 860, height: 600)
        window.center()
        window.delegate = self

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: rect, configuration: config)
        webView.navigationDelegate = self
        webView.autoresizingMask = [.width, .height]
        window.contentView = webView

        // 首次启动时先展示优雅的中文加载态
        let loadingHTML = """
        <!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <style>
          body{margin:0;height:100vh;display:grid;place-items:center;font-family:-apple-system,"PingFang SC",sans-serif;background:#f4f6fa;color:#334155;}
          .box{text-align:center;}
          .dot{width:46px;height:46px;margin:0 auto 14px;border-radius:14px;background:linear-gradient(135deg,#0ea5e9,#10b981);color:#fff;font-weight:800;font-size:22px;display:grid;place-items:center;}
        </style></head>
        <body><div class="box"><div class="dot">M</div><div>正在启动 Mole 清理助手…</div></div></body></html>
        """
        webView.loadHTMLString(loadingHTML, baseURL: nil)
        window.makeKeyAndOrderFront(nil)
    }

    @objc private func reloadPage() {
        webView.load(URLRequest(url: serverURL, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    @objc private func openInBrowser() {
        NSWorkspace.shared.open(serverURL)
    }

    private func ensureBackendAndLoad() {
        DispatchQueue.global(qos: .userInitiated).async {
            if !self.isServerAlive() {
                self.startNodeServer()
                for _ in 0..<30 {
                    if self.isServerAlive() { break }
                    Thread.sleep(forTimeInterval: 0.2)
                }
            }
            DispatchQueue.main.async {
                self.webView.load(URLRequest(url: self.serverURL, cachePolicy: .reloadIgnoringLocalCacheData))
            }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.8) {
            self.ensureBackendAndLoad()
        }
    }

    private func isServerAlive() -> Bool {
        var alive = false
        let sem = DispatchSemaphore(value: 0)
        var req = URLRequest(url: healthURL)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.timeoutInterval = 1.5
        URLSession.shared.dataTask(with: req) { _, resp, _ in
            if let http = resp as? HTTPURLResponse, http.statusCode == 200 {
                alive = true
            }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 2.0)
        return alive
    }

    private func startNodeServer() {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/bash")
        let cmd = """
        export PATH="$HOME/.local/bin:$HOME/.config/mole:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
        NODE_BIN="$(command -v node || echo /usr/local/bin/node)"
        mkdir -p "$HOME/Library/Logs"
        cd "\(projectDir)" && nohup "$NODE_BIN" "\(projectDir)/server.mjs" >> "$HOME/Library/Logs/mole-ui.log" 2>&1 </dev/null &
        """
        task.arguments = ["-c", cmd]
        try? task.run()
        task.waitUntilExit()
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.run()
SWIFT

sed -i '' "s|__PROJECT_DIR__|${PROJECT_DIR}|g" "${TMP_DIR}/main.swift"

echo "3. 正在组装 ${APP_PATH}..."
rm -rf "${APP_PATH}"
mkdir -p "${APP_PATH}/Contents/MacOS" "${APP_PATH}/Contents/Resources"
cp "${TMP_DIR}/AppIcon.icns" "${APP_PATH}/Contents/Resources/AppIcon.icns"

swiftc -O -framework Cocoa -framework WebKit "${TMP_DIR}/main.swift" -o "${APP_PATH}/Contents/MacOS/MoleUI"

cat > "${APP_PATH}/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>Mole清理助手</string>
  <key>CFBundleExecutable</key>
  <string>MoleUI</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>local.yanchao.mole-ui</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Mole清理助手</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.2.0</string>
  <key>CFBundleVersion</key>
  <string>3</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
PLIST

touch "${APP_PATH}"

DESKTOP_ALIAS="${HOME}/Desktop/${APP_NAME}"
rm -rf "${DESKTOP_ALIAS}" "${DESKTOP_ALIAS}.app"
osascript -e "tell application \"Finder\" to make new alias file at POSIX file \"${HOME}/Desktop\" to POSIX file \"${APP_PATH}\" with properties {name:\"${APP_NAME}\"}" >/dev/null 2>&1 || ln -s "${APP_PATH}" "${DESKTOP_ALIAS}.app"

echo "✅ 已编译并安装原生 App：${APP_PATH}"
echo "✅ 桌面快捷方式已更新：${DESKTOP_ALIAS}"
