require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'NodusNearby'
  s.version        = package['version']
  s.summary        = 'Nodus native nearby radio communication module (Network.framework + CoreBluetooth + optional Wi-Fi Aware)'
  s.description    = 'Unified nearby peer-to-peer transport for Nodus without deprecated MultipeerConnectivity.'
  s.license        = { :type => 'UNLICENSED' }
  s.author         = 'Nodus Engineering'
  s.homepage       = 'https://nodus.app'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { :git => 'https://nodus.app/internal.git', :tag => s.version.to_s }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.frameworks = 'Network', 'CoreBluetooth', 'Security', 'CryptoKit'
  s.source_files = '**/*.{h,m,mm,swift}'
end
