cask "oss-browser" do
  arch arm: "arm64", intel: "x64"

  version "0.6.1"
  sha256 arm: "6b20c6a029de7be1d71a86a7d26b4d57f9e0043132f9398f25491ee4924e666d",
         intel: "e00153a040bebb6555f349d11f14bb60f8a11e63237e073e36a818b4505fb744"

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
