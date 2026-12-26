cask "oss-browser" do
  arch arm: "arm64", intel: "x64"

  version "0.6.2"
  sha256 arm: "4fa56c4e4aa219dd4a70429c16ffe619c5514181fb23dfec4e6c93464edef52d",
         intel: "8d243c14f580ee81ccc83466dedf7cec7114f830d17b8cff9b909a3db22ba239"

  url "https://github.com/yulin96/oss-browser/releases/download/v#{version}/oss-browser-#{version}-#{arch}.dmg"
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
