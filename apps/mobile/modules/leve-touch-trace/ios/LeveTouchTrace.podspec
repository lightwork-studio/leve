Pod::Spec.new do |s|
  s.name           = 'LeveTouchTrace'
  s.version        = '1.0.0'
  s.summary        = 'Notes where fingers land while the live workout number pad is open.'
  s.description    = 'Diagnostics for test builds: records nothing until the app starts it.'
  s.license        = 'MPL-2.0'
  s.author         = 'Leve'
  s.homepage       = 'https://github.com/lightwork-studio/leve'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/lightwork-studio/leve.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
