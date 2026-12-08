// Halfstar : lanceur et mise à jour de l'application de bureau (Windows). Voir desktop/LISEZMOI.md › « Mise à jour ».
//
// halfstar-desktop.exe (ce programme) et halfstar.exe (l'application, construite par desktop/build.mjs) sont côte à côte.
// À chaque lancement :
//   1. la version publiée à l'étiquette la plus haute (releases de github.com/HalfstarNetwork/halfstar-desktop, 0.1 < 0.2 <
//      1.0) est comparée à celle installée (.halfstar-version, à côté) ;
//   2. si elle est plus haute, l'archive est téléchargée, vérifiée (empreinte SHA-256 donnée par GitHub) et halfstar.exe est
//      remplacé ; une petite fenêtre de progression ne s'affiche que pendant ce temps ;
//   3. l'application est lancée, avec les arguments reçus.
// Hors connexion ou en cas d'erreur, la version déjà installée est lancée telle quelle. Rien n'est demandé à l'utilisateur.
// Un raccourci « Halfstar » est aussi tenu à jour dans le menu Démarrer : il lance ce programme, avec l'identifiant
// d'application de la fenêtre (fr.halfstar.desktop) ; c'est lui qui donne à Windows le nom et l'icône de Halfstar (barre
// des tâches, lecteur de son en cours).

#include <windows.h>
#include <winhttp.h>
#include <bcrypt.h>
#include <commctrl.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <propsys.h>

#include <nlohmann/json.hpp>

#include <atomic>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <functional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

namespace fs = std::filesystem;
using json = nlohmann::json;

// ============================================================
// Configuration
// ============================================================

constexpr wchar_t GITHUB_REPO[] = L"HalfstarNetwork/halfstar-desktop";
// archive publiée à chaque version par le workflow (.github/workflows/release.yml) : halfstar.exe à la racine, une par
// architecture ; celle de ce programme
#if defined(_M_ARM64) || defined(__aarch64__)
constexpr char ASSET_NAME[] = "halfstar-desktop-windows-arm64.zip";
#else
constexpr char ASSET_NAME[] = "halfstar-desktop-windows-x64.zip";
#endif
constexpr wchar_t APP_NAME[] = L"halfstar.exe";
constexpr wchar_t UPDATER_NAME[] = L"halfstar-desktop.exe";
constexpr wchar_t VERSION_FILE[] = L".halfstar-version";
constexpr wchar_t APP_ID[] = L"fr.halfstar.desktop"; // identifiant de la fenêtre (build.mjs, --identifier)
constexpr wchar_t SHORTCUT_NAME[] = L"Halfstar.lnk";
constexpr wchar_t USER_AGENT[] = L"HalfstarUpdater/2.0";

// ============================================================
// Outils
// ============================================================

std::wstring Widen(const std::string& s)
{
    if (s.empty()) return {};
    const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
    std::wstring out(n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), out.data(), n);
    return out;
}

fs::path ExeDirectory()
{
    std::wstring buffer(MAX_PATH, L'\0');
    for (;;)
    {
        const DWORD n = GetModuleFileNameW(nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
        if (n == 0) throw std::runtime_error("GetModuleFileName failed");
        if (n < buffer.size()) { buffer.resize(n); break; }
        buffer.resize(buffer.size() * 2);
    }
    return fs::path(buffer).parent_path();
}

// Le dossier peut-il être modifié sans droits administrateur ? (pas C:\Program Files, par exemple)
bool Writable(const fs::path& dir)
{
    const fs::path probe = dir / L".halfstar-write-test";
    HANDLE h = CreateFileW(probe.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS,
        FILE_ATTRIBUTE_TEMPORARY | FILE_FLAG_DELETE_ON_CLOSE, nullptr);
    if (h == INVALID_HANDLE_VALUE) return false;
    CloseHandle(h);
    return true;
}

// Dossier où vit l'application : à côté de ce programme s'il est modifiable ; sinon (placé dans C:\Program Files…),
// %LOCALAPPDATA%\Programs\Halfstar, où ce programme est aussi copié (le raccourci du menu Démarrer mène à cette copie,
// pour que les mises à jour suivantes se fassent sans droits administrateur).
fs::path InstallRoot()
{
    const fs::path here = ExeDirectory();
    if (Writable(here)) return here;
    PWSTR base = nullptr;
    if (FAILED(SHGetKnownFolderPath(FOLDERID_UserProgramFiles, KF_FLAG_CREATE, nullptr, &base)))
        throw std::runtime_error("no user program folder");
    const fs::path root = fs::path(base) / L"Halfstar";
    CoTaskMemFree(base);
    fs::create_directories(root);
    std::wstring self(MAX_PATH, L'\0');
    self.resize(GetModuleFileNameW(nullptr, self.data(), MAX_PATH));
    std::error_code ec;
    fs::copy_file(self, root / UPDATER_NAME, fs::copy_options::update_existing, ec);
    return root;
}

// ============================================================
// HTTP
// ============================================================

struct Handle
{
    HINTERNET h = nullptr;
    Handle(HINTERNET v) : h(v) {}
    ~Handle() { if (h) WinHttpCloseHandle(h); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    explicit operator bool() const { return h != nullptr; }
};

// GET, en suivant les redirections (GitHub renvoie les fichiers vers son stockage). `timeoutMs` : délai de chaque étape,
// court pour la vérification (hors connexion, l'application ne doit pas attendre), plus long pour le téléchargement.
void HttpGet(const std::wstring& url, const std::function<void(const BYTE*, DWORD)>& onData,
    const wchar_t* accept, int timeoutMs)
{
    URL_COMPONENTS c{};
    c.dwStructSize = sizeof(c);
    c.dwHostNameLength = c.dwUrlPathLength = c.dwExtraInfoLength = static_cast<DWORD>(-1);
    if (!WinHttpCrackUrl(url.c_str(), 0, 0, &c)) throw std::runtime_error("invalid URL");
    const std::wstring host(c.lpszHostName, c.dwHostNameLength);
    std::wstring path(c.lpszUrlPath, c.dwUrlPathLength);
    if (c.dwExtraInfoLength) path.append(c.lpszExtraInfo, c.dwExtraInfoLength);
    if (c.nScheme != INTERNET_SCHEME_HTTPS) throw std::runtime_error("HTTPS only");

    Handle session(WinHttpOpen(USER_AGENT, WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0));
    if (!session) throw std::runtime_error("WinHttpOpen failed");
    WinHttpSetTimeouts(session.h, timeoutMs, timeoutMs, timeoutMs, timeoutMs);
    Handle connection(WinHttpConnect(session.h, host.c_str(), c.nPort, 0));
    if (!connection) throw std::runtime_error("WinHttpConnect failed");
    Handle request(WinHttpOpenRequest(connection.h, L"GET", path.c_str(), nullptr, WINHTTP_NO_REFERER,
        WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE));
    if (!request) throw std::runtime_error("WinHttpOpenRequest failed");

    std::wstring headers = std::wstring(L"Accept: ") + accept + L"\r\nX-GitHub-Api-Version: 2022-11-28\r\n";
    if (!WinHttpSendRequest(request.h, headers.c_str(), static_cast<DWORD>(-1), WINHTTP_NO_REQUEST_DATA, 0, 0, 0)
        || !WinHttpReceiveResponse(request.h, nullptr))
        throw std::runtime_error("HTTP request failed");

    DWORD status = 0, size = sizeof(status);
    WinHttpQueryHeaders(request.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
        &status, &size, WINHTTP_NO_HEADER_INDEX);
    if (status != 200) throw std::runtime_error("HTTP " + std::to_string(status));

    std::vector<BYTE> buffer(64 * 1024);
    for (;;)
    {
        DWORD read = 0;
        if (!WinHttpReadData(request.h, buffer.data(), static_cast<DWORD>(buffer.size()), &read))
            throw std::runtime_error("download interrupted");
        if (read == 0) break;
        onData(buffer.data(), read);
    }
}

// ============================================================
// GitHub
// ============================================================

struct Release
{
    std::string version;   // nom de l'étiquette, « v1.2.0 »
    std::wstring url;
    std::string sha256;    // vide si GitHub ne la donne pas
    uint64_t size = 0;
};

// Numéros d'une étiquette : « v1.2.10 » → 1, 2, 10 (le « v » et ce qui n'est pas un chiffre séparent les numéros)
std::vector<int> VersionNumbers(const std::string& tag)
{
    std::vector<int> out;
    int current = -1;
    for (char ch : tag)
    {
        if (ch >= '0' && ch <= '9') current = (current < 0 ? 0 : current * 10) + (ch - '0');
        else if (current >= 0) { out.push_back(current); current = -1; }
    }
    if (current >= 0) out.push_back(current);
    while (!out.empty() && out.back() == 0) out.pop_back(); // 1.0 == 1.0.0
    return out;
}

// a < b, numéro par numéro : 0.1 < 0.2 < 0.10 < 1.0
bool VersionLess(const std::string& a, const std::string& b)
{
    return VersionNumbers(a) < VersionNumbers(b);
}

// La version publiée dont l'étiquette est la plus haute (et qui contient l'archive), brouillons exclus.
Release GetLatestRelease()
{
    std::string body;
    HttpGet(std::wstring(L"https://api.github.com/repos/") + GITHUB_REPO + L"/releases?per_page=100",
        [&](const BYTE* d, DWORD n) { body.append(reinterpret_cast<const char*>(d), n); },
        L"application/vnd.github+json", 5000);

    Release best;
    for (const auto& release : json::parse(body))
    {
        if (release.value("draft", false) || !release.contains("tag_name")) continue;
        const std::string tag = release["tag_name"].get<std::string>();
        if (!best.url.empty() && !VersionLess(best.version, tag)) continue;
        for (const auto& asset : release.value("assets", json::array()))
        {
            if (asset.value("name", "") != ASSET_NAME) continue;
            Release r;
            r.version = tag;
            r.url = Widen(asset.at("browser_download_url").get<std::string>());
            r.size = asset.value("size", 0ull);
            const std::string digest = asset.contains("digest") && asset["digest"].is_string() ? asset["digest"].get<std::string>() : "";
            if (digest.rfind("sha256:", 0) == 0) r.sha256 = digest.substr(7);
            best = r;
            break;
        }
    }
    if (best.url.empty()) throw std::runtime_error("no release found");
    return best;
}

// ============================================================
// Version installée
// ============================================================

std::string InstalledVersion(const fs::path& root)
{
    if (!fs::exists(root / APP_NAME)) return {};
    std::ifstream file(root / VERSION_FILE);
    std::string v;
    std::getline(file, v);
    while (!v.empty() && (v.back() == '\r' || v.back() == ' ')) v.pop_back();
    return v;
}

void SaveVersion(const fs::path& root, const std::string& version)
{
    std::ofstream file(root / VERSION_FILE, std::ios::trunc);
    file << version;
    if (!file) throw std::runtime_error("cannot save version");
    SetFileAttributesW((root / VERSION_FILE).c_str(), FILE_ATTRIBUTE_HIDDEN);
}

// ============================================================
// SHA-256
// ============================================================

std::string Sha256(const fs::path& filePath)
{
    BCRYPT_ALG_HANDLE alg = nullptr;
    BCRYPT_HASH_HANDLE hash = nullptr;
    if (BCryptOpenAlgorithmProvider(&alg, BCRYPT_SHA256_ALGORITHM, nullptr, 0) != 0)
        throw std::runtime_error("SHA-256 unavailable");
    std::vector<BYTE> digest(32);
    bool ok = BCryptCreateHash(alg, &hash, nullptr, 0, nullptr, 0, 0) == 0;
    std::ifstream file(filePath, std::ios::binary);
    std::vector<char> buffer(64 * 1024);
    while (ok && file)
    {
        file.read(buffer.data(), buffer.size());
        if (file.gcount() > 0)
            ok = BCryptHashData(hash, reinterpret_cast<PUCHAR>(buffer.data()), static_cast<ULONG>(file.gcount()), 0) == 0;
    }
    ok = ok && file.eof() && BCryptFinishHash(hash, digest.data(), 32, 0) == 0;
    if (hash) BCryptDestroyHash(hash);
    BCryptCloseAlgorithmProvider(alg, 0);
    if (!ok) throw std::runtime_error("SHA-256 failed");

    static constexpr char hex[] = "0123456789abcdef";
    std::string out;
    for (BYTE b : digest) { out += hex[b >> 4]; out += hex[b & 15]; }
    return out;
}

// ============================================================
// Processus
// ============================================================

DWORD Run(std::wstring command, const fs::path& cwd, bool wait)
{
    STARTUPINFOW si{};
    si.cb = sizeof(si);
    PROCESS_INFORMATION pi{};
    if (!CreateProcessW(nullptr, command.data(), nullptr, nullptr, FALSE, wait ? CREATE_NO_WINDOW : 0, nullptr,
        cwd.c_str(), &si, &pi))
        throw std::runtime_error("cannot start process");
    DWORD code = 0;
    if (wait)
    {
        WaitForSingleObject(pi.hProcess, INFINITE);
        GetExitCodeProcess(pi.hProcess, &code);
    }
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return code;
}

fs::path SystemTool(const wchar_t* name)
{
    wchar_t dir[MAX_PATH];
    GetSystemDirectoryW(dir, MAX_PATH);
    return fs::path(dir) / name;
}

// tar.exe (Windows 10 1803 et après) lit les .zip, bien plus vite que PowerShell, gardé en secours
void ExtractZip(const fs::path& archive, const fs::path& destination)
{
    fs::create_directories(destination);
    const fs::path tar = SystemTool(L"tar.exe");
    if (fs::exists(tar)
        && Run(L"\"" + tar.wstring() + L"\" -xf \"" + archive.wstring() + L"\" -C \"" + destination.wstring() + L"\"", destination, true) == 0)
        return;
    auto quote = [](const std::wstring& v) {
        std::wstring r = L"'";
        for (wchar_t ch : v) { if (ch == L'\'') r += L"''"; else r += ch; }
        return r + L"'";
    };
    const std::wstring ps = L"\"" + SystemTool(L"WindowsPowerShell\\v1.0\\powershell.exe").wstring()
        + L"\" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command \"Expand-Archive -LiteralPath "
        + quote(archive.wstring()) + L" -DestinationPath " + quote(destination.wstring()) + L" -Force\"";
    if (Run(ps, destination, true) != 0) throw std::runtime_error("ZIP extraction failed");
}

// ============================================================
// Installation
// ============================================================

// Remplace les fichiers de l'archive à côté de ce programme. Un fichier en cours d'utilisation (halfstar.exe déjà ouvert)
// ne peut pas être écrasé, mais peut être renommé : l'ancien devient <nom>.old, supprimé au prochain lancement.
void InstallFiles(const fs::path& extracted, const fs::path& root)
{
    if (!fs::exists(extracted / APP_NAME)) throw std::runtime_error("halfstar.exe missing in the archive");
    std::vector<std::pair<fs::path, fs::path>> moved; // (destination, ancien renommé), pour revenir en arrière
    try
    {
        for (const auto& entry : fs::recursive_directory_iterator(extracted))
        {
            if (!entry.is_regular_file()) continue;
            const fs::path rel = fs::relative(entry.path(), extracted);
            const std::wstring name = rel.filename().wstring();
            // ce programme ne se remplace pas lui-même (il est en cours d'exécution)
            if (_wcsicmp(name.c_str(), L"halfstar-desktop.exe") == 0 || name == VERSION_FILE) continue;
            const fs::path dest = root / rel;
            fs::create_directories(dest.parent_path());
            if (fs::exists(dest))
            {
                fs::path old = dest;
                old += L".old";
                if (!MoveFileExW(dest.c_str(), old.c_str(), MOVEFILE_REPLACE_EXISTING))
                    throw std::runtime_error("cannot replace a file");
                moved.emplace_back(dest, old);
            }
            fs::copy_file(entry.path(), dest, fs::copy_options::overwrite_existing);
        }
    }
    catch (...)
    {
        for (auto it = moved.rbegin(); it != moved.rend(); ++it)
            MoveFileExW(it->second.c_str(), it->first.c_str(), MOVEFILE_REPLACE_EXISTING);
        throw;
    }
    for (const auto& [dest, old] : moved) DeleteFileW(old.c_str()); // échoue si l'ancien tourne encore : vu au prochain lancement
}

void RemoveLeftovers(const fs::path& root)
{
    std::error_code ec;
    for (const auto& entry : fs::recursive_directory_iterator(root, ec))
        if (entry.is_regular_file(ec) && entry.path().extension() == L".old")
            DeleteFileW(entry.path().c_str());
}

// ============================================================
// Raccourci du menu Démarrer
// ============================================================

// Crée (ou corrige) %APPDATA%\Microsoft\Windows\Start Menu\Programs\Halfstar.lnk → ce programme, avec l'identifiant
// d'application fr.halfstar.desktop et l'icône de halfstar.exe. Un raccourci du même nom qui mène ailleurs (installation
// par Halfstar.msi) est laissé tel quel.
void EnsureShortcut(const fs::path& root)
{
    PWSTR programs = nullptr;
    if (FAILED(SHGetKnownFolderPath(FOLDERID_Programs, 0, nullptr, &programs))) return;
    const fs::path link = fs::path(programs) / SHORTCUT_NAME;
    CoTaskMemFree(programs);

    // l'updater du dossier d'installation (ce programme, ou sa copie dans %LOCALAPPDATA%\Programs\Halfstar)
    std::wstring updater = (root / UPDATER_NAME).wstring();
    if (!fs::exists(updater))
    {
        updater.assign(MAX_PATH, L'\0');
        updater.resize(GetModuleFileNameW(nullptr, updater.data(), MAX_PATH));
    }
    const wchar_t* self = updater.c_str();

    IShellLinkW* shell = nullptr;
    if (FAILED(CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&shell)))) return;
    IPersistFile* file = nullptr;
    if (SUCCEEDED(shell->QueryInterface(IID_PPV_ARGS(&file))))
    {
        bool write = true;
        if (fs::exists(link) && SUCCEEDED(file->Load(link.c_str(), STGM_READ)))
        {
            wchar_t target[MAX_PATH] = {};
            shell->GetPath(target, MAX_PATH, nullptr, SLGP_RAWPATH);
            const fs::path t(target);
            const bool ours = _wcsicmp(t.filename().c_str(), L"halfstar-desktop.exe") == 0;
            // déjà bon, ou celui d'une autre installation qui existe encore : rien à faire
            if ((ours && _wcsicmp(target, self) == 0) || (!ours && fs::exists(t))) write = false;
        }
        if (write)
        {
            const std::wstring icon = (root / APP_NAME).wstring();
            shell->SetPath(self);
            shell->SetWorkingDirectory(root.c_str());
            shell->SetDescription(L"Halfstar");
            shell->SetIconLocation(icon.c_str(), 0);
            IPropertyStore* store = nullptr;
            if (SUCCEEDED(shell->QueryInterface(IID_PPV_ARGS(&store))))
            {
                // PKEY_AppUserModel_ID
                static const PROPERTYKEY key = { { 0x9F4C2855, 0x9F79, 0x4B39, { 0xA8, 0xD0, 0xE1, 0xD4, 0x2D, 0xE1, 0xD5, 0xF3 } }, 5 };
                PROPVARIANT value{};
                value.vt = VT_LPWSTR;
                const size_t bytes = (wcslen(APP_ID) + 1) * sizeof(wchar_t);
                value.pwszVal = static_cast<LPWSTR>(CoTaskMemAlloc(bytes));
                if (value.pwszVal)
                {
                    memcpy(value.pwszVal, APP_ID, bytes);
                    store->SetValue(key, value);
                    store->Commit();
                    PropVariantClear(&value);
                }
                store->Release();
            }
            file->Save(link.c_str(), TRUE);
        }
        file->Release();
    }
    shell->Release();
}

// ============================================================
// Fenêtre de progression (seulement pendant un téléchargement)
// ============================================================

constexpr UINT WM_APP_SHOW = WM_APP + 1;     // une mise à jour commence
constexpr UINT WM_APP_PROGRESS = WM_APP + 2; // wParam : 0 à 1000
constexpr UINT WM_APP_DONE = WM_APP + 3;

HWND g_window = nullptr, g_text = nullptr, g_bar = nullptr;

LRESULT CALLBACK WindowProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp)
{
    switch (msg)
    {
    case WM_APP_SHOW:
        ShowWindow(hwnd, SW_SHOWNORMAL);
        SetForegroundWindow(hwnd);
        return 0;
    case WM_APP_PROGRESS:
        if (g_bar)
        {
            // barre animée tant que la taille est inconnue
            if (wp > 1000) SendMessageW(g_bar, PBM_SETMARQUEE, TRUE, 30);
            else SendMessageW(g_bar, PBM_SETPOS, wp, 0);
        }
        return 0;
    case WM_APP_DONE:
        DestroyWindow(hwnd);
        return 0;
    case WM_CLOSE:
        return 0; // la mise à jour se termine d'elle-même
    case WM_CTLCOLORSTATIC:
        SetBkMode(reinterpret_cast<HDC>(wp), TRANSPARENT);
        return reinterpret_cast<LRESULT>(GetSysColorBrush(COLOR_WINDOW));
    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcW(hwnd, msg, wp, lp);
}

void CreateProgressWindow(HINSTANCE instance)
{
    WNDCLASSW wc{};
    wc.lpfnWndProc = WindowProc;
    wc.hInstance = instance;
    wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    wc.hbrBackground = GetSysColorBrush(COLOR_WINDOW);
    wc.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(1));
    wc.lpszClassName = L"HalfstarUpdater";
    RegisterClassW(&wc);

    const UINT dpi = GetDpiForSystem();
    auto px = [dpi](int v) { return MulDiv(v, dpi, 96); };
    RECT r{ 0, 0, px(360), px(96) };
    const DWORD style = WS_CAPTION | WS_SYSMENU;
    AdjustWindowRectEx(&r, style, FALSE, 0);
    const int w = r.right - r.left, h = r.bottom - r.top;
    g_window = CreateWindowExW(0, wc.lpszClassName, L"Halfstar", style,
        (GetSystemMetrics(SM_CXSCREEN) - w) / 2, (GetSystemMetrics(SM_CYSCREEN) - h) / 2, w, h,
        nullptr, nullptr, instance, nullptr);

    NONCLIENTMETRICSW ncm{};
    ncm.cbSize = sizeof(ncm);
    SystemParametersInfoForDpi(SPI_GETNONCLIENTMETRICS, sizeof(ncm), &ncm, 0, dpi);
    HFONT font = CreateFontIndirectW(&ncm.lfMessageFont);

    const LANGID lang = PRIMARYLANGID(GetUserDefaultUILanguage());
    const wchar_t* label = lang == LANG_FRENCH ? L"Mise à jour de Halfstar…"
        : lang == LANG_GERMAN ? L"Halfstar wird aktualisiert…"
        : lang == LANG_SPANISH ? L"Actualizando Halfstar…"
        : lang == LANG_ITALIAN ? L"Aggiornamento di Halfstar…"
        : lang == LANG_PORTUGUESE ? L"Atualizando o Halfstar…"
        : L"Updating Halfstar…";
    g_text = CreateWindowExW(0, L"STATIC", label, WS_CHILD | WS_VISIBLE, px(20), px(20), px(320), px(20),
        g_window, nullptr, instance, nullptr);
    g_bar = CreateWindowExW(0, PROGRESS_CLASSW, nullptr, WS_CHILD | WS_VISIBLE | PBS_SMOOTH, px(20), px(52), px(320), px(14),
        g_window, nullptr, instance, nullptr);
    SendMessageW(g_text, WM_SETFONT, reinterpret_cast<WPARAM>(font), TRUE);
    SendMessageW(g_bar, PBM_SETRANGE32, 0, 1000);
}

// ============================================================
// Mise à jour
// ============================================================

// Renvoie un message d'erreur à montrer seulement si l'application n'est pas installée du tout.
std::string Update(const fs::path& root)
{
    const fs::path temp = fs::temp_directory_path() / L"HalfstarUpdater";
    try
    {
        const Release release = GetLatestRelease();
        // à jour : rien à télécharger (seulement si la version publiée est plus haute que celle installée)
        const std::string installed = InstalledVersion(root);
        if (!installed.empty() && !VersionLess(installed, release.version)) return {};

        PostMessageW(g_window, WM_APP_SHOW, 0, 0);
        std::error_code ec;
        fs::remove_all(temp, ec);
        fs::create_directories(temp);
        const fs::path archive = temp / L"update.zip";
        {
            std::ofstream out(archive, std::ios::binary | std::ios::trunc);
            if (!out) throw std::runtime_error("cannot write the download");
            uint64_t done = 0;
            PostMessageW(g_window, WM_APP_PROGRESS, release.size ? 0 : 1001, 0);
            HttpGet(release.url, [&](const BYTE* d, DWORD n) {
                out.write(reinterpret_cast<const char*>(d), n);
                if (!out) throw std::runtime_error("cannot write the download");
                done += n;
                if (release.size) PostMessageW(g_window, WM_APP_PROGRESS, static_cast<WPARAM>(std::min<uint64_t>(950, done * 950 / release.size)), 0);
            }, L"application/octet-stream", 30000);
        }
        if (!release.sha256.empty() && Sha256(archive) != release.sha256)
            throw std::runtime_error("SHA-256 mismatch");
        const fs::path extracted = temp / L"files";
        ExtractZip(archive, extracted);
        InstallFiles(extracted, root);
        SaveVersion(root, release.version);
        PostMessageW(g_window, WM_APP_PROGRESS, 1000, 0);
        fs::remove_all(temp, ec);
        return {};
    }
    catch (const std::exception& e)
    {
        std::error_code ec;
        fs::remove_all(temp, ec);
        return e.what();
    }
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR args, int)
{
    CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
    fs::path root;
    try { root = InstallRoot(); }
    catch (const std::exception&) { root = ExeDirectory(); }
    INITCOMMONCONTROLSEX icc{ sizeof(icc), ICC_PROGRESS_CLASS };
    InitCommonControlsEx(&icc);

    RemoveLeftovers(root);
    CreateProgressWindow(instance);

    std::string error;
    std::thread worker([&] {
        error = Update(root);
        PostMessageW(g_window, WM_APP_DONE, 0, 0);
    });
    MSG msg;
    while (GetMessageW(&msg, nullptr, 0, 0) > 0)
    {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    worker.join();

    const fs::path app = root / APP_NAME;
    if (!fs::exists(app))
    {
        const std::wstring text = L"Halfstar n'a pas pu être installé. Vérifiez la connexion à Internet, puis relancez "
            L"halfstar-desktop.exe.\n\nHalfstar could not be installed. Check your Internet connection and try again.\n\n"
            + Widen(error);
        MessageBoxW(nullptr, text.c_str(), L"Halfstar", MB_ICONERROR | MB_OK);
        CoUninitialize();
        return 1;
    }

    EnsureShortcut(root);
    CoUninitialize();

    try
    {
        Run(L"\"" + app.wstring() + L"\"" + (args && *args ? std::wstring(L" ") + args : L""), root, false);
    }
    catch (const std::exception&)
    {
        MessageBoxW(nullptr, L"Halfstar n'a pas pu être lancé.\n\nHalfstar could not be started.", L"Halfstar", MB_ICONERROR | MB_OK);
        return 1;
    }
    return 0;
}
