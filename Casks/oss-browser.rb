cask "oss-browser" do
  depends_on arch: :arm64

  version "0.6.3"
  sha256 "7d69780492cb027bcadde23040352639b688c2ae9ddee10e49392e44d8222289"

  url "https://github.com/yulin96/oss-browser/releases/download/v#{version}/oss-browser-#{version}-arm64.dmg"
  name "OSS Browser"
  desc "Independent desktop client for Alibaba Cloud OSS"
  homepage "https://github.com/yulin96/oss-browser"

  livecheck do
    url :url
    strategy :github_latest
  end

  app "OSS Browser.app"

  postflight_steps do
    run "/usr/bin/xattr",
        args: ["-dr", "com.apple.quarantine", "{{appdir}}/OSS Browser.app"]
  end

  zap trash: [
    "~/Library/Application Support/com.yulin96.ossbrowser",
    "~/Library/WebKit/com.yulin96.ossbrowser",
  ]
end
