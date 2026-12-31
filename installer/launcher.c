// SmashBoard.exe: runs the bundled Node.js program without a window, restarts it if it stops, and shows a tray icon.
// Started a second time (desktop shortcut) it only opens the kitchen board, in a window of its own without tabs or address bar.
//   /startup  no window (start with Windows)      /tv  the customer screen, on the second monitor if there is one
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <winsock2.h>
#include <shellapi.h>
#include <shlobj.h>
#include <stdio.h>

#define WM_TRAY (WM_APP + 1)
enum { ID_OPEN = 1, ID_TV, ID_LOG, ID_EXIT };

static HWND window;
static HANDLE job, quitEvent;
static NOTIFYICONDATAW tray;
static UINT taskbarCreated;
static wchar_t dir[MAX_PATH], dataDir[MAX_PATH], logFile[MAX_PATH + 32], webPort[16];

// Chrome or Edge (every Windows 10 and 11 has Edge) can show one page as a plain window
static int findBrowser(wchar_t *exe) {
  const wchar_t *names[] = { L"chrome.exe", L"msedge.exe" }; HKEY roots[] = { HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER };
  for (int n = 0; n < 2; n++) for (int r = 0; r < 2; r++) {
    wchar_t key[128]; DWORD size = MAX_PATH * sizeof(wchar_t);
    swprintf(key, 128, L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\%ls", names[n]);
    if (RegGetValueW(roots[r], key, NULL, RRF_RT_REG_SZ, NULL, exe, &size) == ERROR_SUCCESS && GetFileAttributesW(exe) != INVALID_FILE_ATTRIBUTES) return 1;
  }
  return 0;
}

struct search { int tv; HWND found; };
static BOOL CALLBACK isOurWindow(HWND w, LPARAM p) {
  struct search *s = (struct search *)p; wchar_t cls[64], title[128]; const wchar_t *end = L"Smash Board";
  if (!IsWindowVisible(w) || !GetClassNameW(w, cls, 64) || wcsncmp(cls, L"Chrome_WidgetWin", 16) || !GetWindowTextW(w, title, 128)) return TRUE;
  size_t n = wcslen(title), e = wcslen(end);                     // in a normal browser window the title ends with the browser's name
  if (s->tv ? wcscmp(title, L"Order Status") == 0 : n >= e && wcscmp(title + n - e, end) == 0) { s->found = w; return FALSE; }
  return TRUE;
}

static BOOL CALLBACK secondMonitor(HMONITOR m, HDC dc, LPRECT r, LPARAM p) {
  (void)dc; MONITORINFO info = { 0 }; info.cbSize = sizeof info;
  if (GetMonitorInfoW(m, &info) && !(info.dwFlags & MONITORINFOF_PRIMARY)) { *(RECT *)p = *r; return FALSE; }
  return TRUE;
}

static void openPage(int tv) {
  struct search s = { tv, NULL }; EnumWindows(isOurWindow, (LPARAM)&s);
  if (s.found) { if (IsIconic(s.found)) ShowWindow(s.found, SW_RESTORE); SetForegroundWindow(s.found); return; }

  wchar_t url[128], exe[MAX_PATH], local[MAX_PATH], profile[MAX_PATH + 40], command[MAX_PATH * 3 + 400], place[120] = L"";
  swprintf(url, 128, L"http://localhost:%ls%ls", webPort, tv ? L"/display?app=1" : L"/?app=1");
  if (findBrowser(exe) && SUCCEEDED(SHGetFolderPathW(NULL, CSIDL_LOCAL_APPDATA, NULL, 0, local))) {
    // its own profile: independent of the person's browser, and the TV may speak without a click
    swprintf(profile, MAX_PATH + 40, L"%ls\\SmashBoard", local); CreateDirectoryW(profile, NULL);
    wcscat(profile, tv ? L"\\tv" : L"\\board"); CreateDirectoryW(profile, NULL);
    if (tv) {
      RECT r = { 0 }; EnumDisplayMonitors(NULL, NULL, secondMonitor, (LPARAM)&r);
      if (r.right > r.left) swprintf(place, 120, L" --window-position=%ld,%ld --window-size=%ld,%ld", r.left, r.top, r.right - r.left, r.bottom - r.top);
      wcscat(place, L" --start-fullscreen");
    } else wcscpy(place, L" --start-maximized");
    swprintf(command, MAX_PATH * 3 + 400, L"\"%ls\" --app=%ls --user-data-dir=\"%ls\" --no-first-run --no-default-browser-check --disable-sync --autoplay-policy=no-user-gesture-required%ls", exe, url, profile, place);
    STARTUPINFOW si = { 0 }; si.cb = sizeof si; PROCESS_INFORMATION pi = { 0 };
    if (CreateProcessW(exe, command, NULL, NULL, FALSE, 0, NULL, profile, &si, &pi)) { CloseHandle(pi.hThread); CloseHandle(pi.hProcess); return; }   // started in its own folder, so it never blocks an update
  }
  ShellExecuteW(NULL, L"open", url, NULL, NULL, SW_SHOWNORMAL);
}

static void notify(const wchar_t *title, const wchar_t *text) {
  tray.uFlags = NIF_INFO; tray.dwInfoFlags = NIIF_WARNING;
  lstrcpynW(tray.szInfoTitle, title, 64); lstrcpynW(tray.szInfo, text, 256);
  Shell_NotifyIconW(NIM_MODIFY, &tray);
}

static void addTray(void) {
  tray.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
  Shell_NotifyIconW(NIM_ADD, &tray);
}

static HANDLE openLog(void) {
  WIN32_FILE_ATTRIBUTE_DATA info;
  if (GetFileAttributesExW(logFile, GetFileExInfoStandard, &info) && info.nFileSizeLow > 2 * 1024 * 1024) {   // keep one old log
    wchar_t old[MAX_PATH + 40]; swprintf(old, MAX_PATH + 40, L"%ls.old", logFile);
    MoveFileExW(logFile, old, MOVEFILE_REPLACE_EXISTING);
  }
  SECURITY_ATTRIBUTES sa = { sizeof sa, NULL, TRUE };
  return CreateFileW(logFile, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, &sa, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
}

// runs the program again and again until the person chooses Exit
static DWORD WINAPI keepRunning(void *unused) {
  (void)unused;
  int quickStops = 0;
  while (WaitForSingleObject(quitEvent, 0) == WAIT_TIMEOUT) {
    wchar_t command[MAX_PATH * 2];
    swprintf(command, MAX_PATH * 2, L"\"%ls\\node.exe\" --no-warnings server.js", dir);
    HANDLE log = openLog();
    STARTUPINFOW si = { 0 }; si.cb = sizeof si; PROCESS_INFORMATION pi = { 0 };
    si.dwFlags = STARTF_USESTDHANDLES; si.hStdOutput = si.hStdError = log;
    ULONGLONG began = GetTickCount64();
    if (CreateProcessW(NULL, command, NULL, NULL, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED, NULL, dir, &si, &pi)) {
      AssignProcessToJobObject(job, pi.hProcess);   // the program can never outlive this launcher
      ResumeThread(pi.hThread); CloseHandle(pi.hThread);
      HANDLE both[2] = { quitEvent, pi.hProcess };
      if (WaitForMultipleObjects(2, both, FALSE, INFINITE) == WAIT_OBJECT_0) TerminateProcess(pi.hProcess, 0);
      CloseHandle(pi.hProcess);
    }
    if (log != INVALID_HANDLE_VALUE) CloseHandle(log);
    quickStops = GetTickCount64() - began < 60000 ? quickStops + 1 : 0;
    if (quickStops == 2) notify(L"Smash Board cannot start", L"Orders are not arriving. Right-click this icon and choose Show log to see why.");
    if (WaitForSingleObject(quitEvent, quickStops > 2 ? 15000 : 2000) == WAIT_OBJECT_0) break;
  }
  return 0;
}

// waits until the page answers, so the browser never opens on an error page
static DWORD WINAPI openWhenReady(void *tv) {
  WSADATA wsa; if (WSAStartup(MAKEWORD(2, 2), &wsa)) return 0;
  struct sockaddr_in to = { 0 }; to.sin_family = AF_INET; to.sin_port = htons((u_short)_wtoi(webPort)); to.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  for (int i = 0; i < 60; i++) {
    SOCKET s = socket(AF_INET, SOCK_STREAM, 0);
    int ok = connect(s, (struct sockaddr *)&to, sizeof to) == 0; closesocket(s);
    if (ok) { openPage(tv != NULL); break; }
    Sleep(500);
  }
  WSACleanup(); return 0;
}

static void showMenu(void) {
  POINT p; GetCursorPos(&p);
  HMENU m = CreatePopupMenu();
  AppendMenuW(m, MF_STRING, ID_OPEN, L"Open kitchen board");
  AppendMenuW(m, MF_STRING, ID_TV, L"Open customer TV");
  AppendMenuW(m, MF_STRING, ID_LOG, L"Show log");
  AppendMenuW(m, MF_SEPARATOR, 0, NULL);
  AppendMenuW(m, MF_STRING, ID_EXIT, L"Exit");
  SetMenuDefaultItem(m, ID_OPEN, FALSE);
  SetForegroundWindow(window);
  TrackPopupMenu(m, TPM_RIGHTBUTTON, p.x, p.y, 0, window, NULL);
  PostMessageW(window, WM_NULL, 0, 0);
  DestroyMenu(m);
}

static LRESULT CALLBACK onMessage(HWND w, UINT msg, WPARAM wp, LPARAM lp) {
  if (msg == taskbarCreated && msg) { addTray(); return 0; }   // Explorer restarted: put the icon back
  switch (msg) {
    case WM_TRAY:
      if (lp == WM_LBUTTONDBLCLK) openPage(0); else if (lp == WM_RBUTTONUP || lp == WM_LBUTTONUP) showMenu();
      return 0;
    case WM_COMMAND:
      switch (LOWORD(wp)) {
        case ID_OPEN: openPage(0); break;
        case ID_TV: openPage(1); break;
        case ID_LOG: ShellExecuteW(NULL, L"open", L"notepad.exe", logFile, NULL, SW_SHOWNORMAL); break;
        case ID_EXIT:
          if (MessageBoxW(w, L"New orders will stop arriving on the kitchen screen and the TV.\n\nStop Smash Board?", L"Smash Board", MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2 | MB_TOPMOST) == IDYES) DestroyWindow(w);
      }
      return 0;
    case WM_DESTROY: Shell_NotifyIconW(NIM_DELETE, &tray); PostQuitMessage(0); return 0;
  }
  return DefWindowProcW(w, msg, wp, lp);
}

static void setDefaultEnv(const wchar_t *name, const wchar_t *value) {
  if (!GetEnvironmentVariableW(name, NULL, 0)) SetEnvironmentVariableW(name, value);
}

int WINAPI WinMain(HINSTANCE inst, HINSTANCE prev, LPSTR args, int show) {
  (void)prev; (void)show;
  int atLogin = strstr(args, "/startup") != NULL, tv = strstr(args, "/tv") != NULL;
  wchar_t programData[MAX_PATH];
  GetModuleFileNameW(NULL, dir, MAX_PATH); *wcsrchr(dir, L'\\') = 0;
  SHGetFolderPathW(NULL, CSIDL_COMMON_APPDATA, NULL, 0, programData);
  swprintf(dataDir, MAX_PATH, L"%ls\\SmashBoard", programData);
  setDefaultEnv(L"DATA_DIR", dataDir); setDefaultEnv(L"HTTP_PORT", L"3100"); setDefaultEnv(L"KOT_PORT", L"9100");
  GetEnvironmentVariableW(L"DATA_DIR", dataDir, MAX_PATH); GetEnvironmentVariableW(L"HTTP_PORT", webPort, 16);
  CreateDirectoryW(dataDir, NULL);
  swprintf(logFile, MAX_PATH + 32, L"%ls\\smashboard.log", dataDir);

  CreateMutexW(NULL, FALSE, L"Global\\SmashBoardLauncher");
  if (GetLastError() == ERROR_ALREADY_EXISTS || GetLastError() == ERROR_ACCESS_DENIED) { if (!atLogin) openPage(tv); return 0; }

  job = CreateJobObjectW(NULL, NULL);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limit = { 0 };
  limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limit, sizeof limit);
  quitEvent = CreateEventW(NULL, TRUE, FALSE, NULL);

  taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
  WNDCLASSW wc = { 0 }; wc.lpfnWndProc = onMessage; wc.hInstance = inst; wc.lpszClassName = L"SmashBoardTray";
  RegisterClassW(&wc);
  window = CreateWindowW(wc.lpszClassName, L"Smash Board tray", 0, 0, 0, 0, 0, NULL, NULL, inst, NULL);
  tray.cbSize = sizeof tray; tray.hWnd = window; tray.uID = 1; tray.uCallbackMessage = WM_TRAY;
  tray.hIcon = LoadIconW(inst, MAKEINTRESOURCEW(1)); lstrcpynW(tray.szTip, L"Smash Board is running", 128);
  addTray();

  HANDLE worker = CreateThread(NULL, 0, keepRunning, NULL, 0, NULL);
  if (!atLogin) CloseHandle(CreateThread(NULL, 0, openWhenReady, tv ? (void *)1 : NULL, 0, NULL));
  MSG msg; while (GetMessageW(&msg, NULL, 0, 0) > 0) { TranslateMessage(&msg); DispatchMessageW(&msg); }
  SetEvent(quitEvent); WaitForSingleObject(worker, 5000);
  return 0;
}
