cmake_minimum_required(VERSION 3.25)

# Path to Steinberg's VST3 SDK (https://github.com/steinbergmedia/vst3sdk). The default is where it sat when this was built; pass -DVST3_SDK=<folder> to use your own copy.
set(VST3_SDK "${CMAKE_CURRENT_SOURCE_DIR}/../../vocoder-build/vst3sdk" CACHE PATH "VST3 SDK folder")

set(SMTG_ENABLE_VST3_PLUGIN_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SMTG_ENABLE_VST3_HOSTING_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SMTG_ENABLE_VSTGUI_SUPPORT OFF CACHE BOOL "" FORCE)
set(SMTG_CREATE_PLUGIN_LINK OFF CACHE BOOL "" FORCE)

project(KniftyGuitar VERSION 1.5.0 LANGUAGES C CXX)

add_subdirectory(${VST3_SDK} ${PROJECT_BINARY_DIR}/vst3sdk)
smtg_enable_vst3_sdk()

smtg_add_vst3plugin(KniftyGuitar
    source/plugin.cpp
    source/guitar.h
    source/fingering.h
    source/json.h
    ${VST3_SDK}/public.sdk/source/vst/vstsinglecomponenteffect.cpp
)
target_link_libraries(KniftyGuitar PRIVATE sdk)
target_compile_features(KniftyGuitar PRIVATE cxx_std_17)
target_compile_options(KniftyGuitar PRIVATE -ffp-contract=off)

# The window: WebView2 (Microsoft's SDK, unpacked beside the build; see README) showing the page itself
set(WEBVIEW2_SDK "${CMAKE_CURRENT_SOURCE_DIR}/../../guitar-build/webview2/pkg" CACHE PATH "WebView2 SDK folder (the unpacked NuGet package)")
target_include_directories(KniftyGuitar PRIVATE "${WEBVIEW2_SDK}/build/native/include")
target_link_libraries(KniftyGuitar PRIVATE shlwapi ole32 shell32)
# the page's files, unchanged, with ui/engine.js in place of the page's engine; the loader DLL beside the plugin.
# A target of its own, so a change to the page is copied even when the plugin itself is not rebuilt.
set(UI_DIR "$<TARGET_FILE_DIR:KniftyGuitar>/../Resources/ui")
add_custom_target(KniftyGuitarWindow ALL
    COMMAND ${CMAKE_COMMAND} -E make_directory "${UI_DIR}/js"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different "${CMAKE_CURRENT_SOURCE_DIR}/../index.html" "${CMAKE_CURRENT_SOURCE_DIR}/../style.css" "${UI_DIR}"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different "${CMAKE_CURRENT_SOURCE_DIR}/../js/main.js" "${CMAKE_CURRENT_SOURCE_DIR}/../js/fingering.js" "${UI_DIR}/js"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different "${CMAKE_CURRENT_SOURCE_DIR}/ui/engine.js" "${UI_DIR}/js/engine.js"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different "${WEBVIEW2_SDK}/build/native/x64/WebView2Loader.dll" "$<TARGET_FILE_DIR:KniftyGuitar>"
    COMMAND ${CMAKE_COMMAND} -E copy_if_different "${WEBVIEW2_SDK}/LICENSE.txt" "$<TARGET_FILE_DIR:KniftyGuitar>/../Resources/WebView2-LICENSE.txt"
    VERBATIM)
add_dependencies(KniftyGuitarWindow KniftyGuitar)

# The built plugin reads the banks of this project where they are (the installed one carries its own copy).
get_filename_component(BANK_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../bank" ABSOLUTE)
file(WRITE "${PROJECT_BINARY_DIR}/bank.path" "${BANK_DIR}")
smtg_target_add_plugin_resources(KniftyGuitar RESOURCES "${PROJECT_BINARY_DIR}/bank.path")

if(MINGW)
    # Steinberg's validator starts at wmain, which MinGW only links with -municode
    target_link_options(validator PRIVATE -municode -static)
    # without -static the tool looks for MinGW's runtime DLLs and may find another program's older copy
    target_link_options(moduleinfotool PRIVATE -static)
    # one self-contained DLL: no MinGW runtime files needed next to Cubase
    target_link_options(KniftyGuitar PRIVATE -static -static-libgcc -static-libstdc++)
endif()

# The hand alone, for comparing with the JS (see test/port_test.mjs)
add_executable(port_test test/port_test.cpp)
target_compile_features(port_test PRIVATE cxx_std_17)

# Test host: plays notes through the built plugin the way a host does (see test/offline_host.cpp)
add_executable(offline_host test/offline_host.cpp ${VST3_SDK}/public.sdk/source/vst/hosting/module_win32.cpp)
target_link_libraries(offline_host PRIVATE sdk_hosting)
target_compile_features(offline_host PRIVATE cxx_std_17)
if(MINGW)
    target_link_options(port_test PRIVATE -static)
    target_link_options(offline_host PRIVATE -static)
endif()

# Live host for trying the window outside Cubase (see test/editor_host.cpp)
add_executable(editor_host test/editor_host.cpp ${VST3_SDK}/public.sdk/source/vst/hosting/module_win32.cpp)
target_link_libraries(editor_host PRIVATE sdk_hosting ole32 user32)
target_compile_features(editor_host PRIVATE cxx_std_17)
if(MINGW)
    target_link_options(editor_host PRIVATE -static -mwindows)
endif()
