# Lanceur et mise à jour de l'application de bureau (Windows) : halfstar-desktop.exe. Voir main.cpp et ../LISEZMOI.md.
# Construire : build.bat (CMake et Visual Studio Build Tools, comme l'application).
cmake_minimum_required(VERSION 3.20)

# exécutable autonome : le runtime C++ est inclus, rien à installer chez l'utilisateur (/MT)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
cmake_policy(SET CMP0091 NEW)

project(HalfstarUpdater LANGUAGES CXX RC)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(NOT WIN32)
    message(FATAL_ERROR "Halfstar Updater is Windows-only")
endif()

include(FetchContent)
FetchContent_Declare(
    nlohmann_json
    URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_MakeAvailable(nlohmann_json)

# WIN32 : pas de console
add_executable(halfstar_updater WIN32 main.cpp updater.rc)
set_target_properties(halfstar_updater PROPERTIES OUTPUT_NAME "halfstar-desktop")

target_link_libraries(halfstar_updater PRIVATE
    nlohmann_json::nlohmann_json
    winhttp bcrypt comctl32 shell32 ole32 uuid
)

target_compile_definitions(halfstar_updater PRIVATE
    UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN _WIN32_WINNT=0x0A00 WINVER=0x0A00
)

if(MSVC)
    target_compile_options(halfstar_updater PRIVATE /utf-8 /W4)
    # le manifeste vient de updater.rc
    target_link_options(halfstar_updater PRIVATE /MANIFEST:NO)
endif()
