// Apache-2.0: the interface of Open Grid without the engine: what each screen contains, how focus moves, what a key does,
// and a list of boxes, texts, lines and pictures to draw (docs/ue5_ui.md).
//
// Why it has no engine types: it can be compiled with any C++20 compiler, so tools/ue5/test_ui.py plays through the menu
// and tools/ue5/preview_ui.py draws it without Unreal. In the game, SOpenGridMenu paints the list and passes the keys on,
// and UOpenGridMenuSubsystem is the Host: files, cars, races, settings, network.
//
// The screens are built anew every frame: a screen function places its entries, and an entry says on the spot whether it
// has the focus and whether it was pressed. So the place on the screen, the mouse area and the action are one line each.
#pragma once

#include "OpenGridUiJson.h"
#include "OpenGridUiTokens.h"

#include <functional>
#include <map>
#include <string>
#include <vector>

namespace ogui
{
enum class Screen : std::uint8_t { None, Home, Cities, Race, Garage, Market, Multiplayer, Career, Settings, Pause, Results, Loading };
enum class Key : std::uint8_t { Up, Down, Left, Right, Accept, Back, Previous, Next, Extra, Menu, Erase, Paste };
enum class Device : std::uint8_t { Keyboard, Gamepad };

/** one thing to draw; the list is in drawing order */
struct DrawCmd
{
    enum class Op : std::uint8_t { Box, Gradient, Text, Lines, Picture } op = Op::Box;
    float x = 0.0f, y = 0.0f, w = 0.0f, h = 0.0f;           // Text: x and y are the left end of the BASELINE
    Color color, color2;                                    // Gradient: from color to color2
    bool vertical = false;                                  // Gradient: from top to bottom, otherwise from left to right
    Font font = Font::Regular;
    float size = 0.0f;                                      // Text: height of the em square; Lines: width of the line
    std::string text;                                       // Text: UTF-8; Picture: path below Content/UI
    std::vector<float> points;                              // Lines: x, y, x, y...
};

struct CityInfo { std::string id, name, district, country, blurb, route; bool leftHand = false; double routeKm = 0.0; };
struct CarInfo { std::string id, name, brand, tag, config, paint, layout, engine; int price = 0, level = 1, hp = 0, kg = 0, vmax = 0; double grip = 0.0, accel = 0.0, downforce = 0.0; };
struct GarageOption { std::string id, name; Json set; };
struct GarageGroup { std::string key, name, kind; std::vector<GarageOption> options; };
struct GarageTab { std::string id, name; std::vector<GarageGroup> groups; };

/** a street grid file: docs/ui_design.md, "Shared files" */
struct StreetGrid
{
    struct Road { int kind = 2; std::vector<float> points; float length = 0.0f; };
    bool valid = false;
    double km = 0.0;
    float width = 1000.0f, height = 1000.0f;
    std::vector<Road> roads;                                // main roads first
    std::vector<std::vector<float>> water;
    std::vector<float> route;
    float total = 0.0f;                                     // length of all roads together
    static StreetGrid parse(const Json& file);
};

struct RaceSetup { std::string city; int laps = 3; int weather = 0; int countdown = 3; };
struct RaceRow { std::string name; double seconds = 0.0; double bestLap = 0.0; bool finished = true; bool you = false; };
struct RaceResult { int place = 1; double seconds = 0.0; double bestLap = 0.0; int xp = 0; int credits = 0; std::vector<RaceRow> rows; };
struct PartyMember { std::string name, car; bool leader = false, you = false, ready = false; };
struct PartyState { enum class Link : std::uint8_t { Off, Connecting, On, Lost } link = Link::Off; bool leader = true; std::string city, note; std::vector<PartyMember> members; };
struct Account { bool signedIn = false; std::string name, licence; int xp = 0, credits = 0; double rating = 0.0, safety = 0.0; };
/** what the player sees while driving: speed and gear, and in a race the lap and the times */
struct Readout { bool shown = false; int kmh = 0; std::string gear; bool racing = false; double countdown = 0.0, time = 0.0, last = 0.0, best = 0.0; int lap = 1, laps = 1; };
struct DrivingHelp { bool abs = true, traction = true, stability = true, automatic = true; int steering = 1; };

/** What the interface needs from the game. The answers may change at any time; they are asked for again every frame. */
class Host
{
public:
    virtual ~Host() = default;
    // drawing
    virtual float textWidth(Font font, float size, const std::string& text) = 0;
    /** asks for a picture below Content/UI; it is drawn once it is Ready */
    enum class PictureState : std::uint8_t { Waiting, Ready, Missing };
    virtual PictureState pictureState(const std::string& path) = 0;
    virtual bool readFile(const std::string& path, std::string& out) = 0;
    virtual void save(const std::string& json) = 0;
    // what is in this build
    virtual bool cityBuilt(const std::string& city) = 0;
    virtual bool carBuilt(const std::string& car) = 0;
    virtual bool partBuilt(const std::string& car, const std::string& key, const std::string& part) = 0;
    // actions
    virtual void showCar(const CarInfo& car, const std::string& lookJson) = 0;
    virtual void drive(const std::string& city) = 0;
    virtual void race(const RaceSetup& setup) = 0;
    virtual void resume() = 0;
    virtual void restart() = 0;
    virtual void leave() = 0;
    virtual void quit() = 0;
    virtual void openLink(const std::string& url) = 0;
    virtual void applyHelp(const DrivingHelp& help) = 0;
    /** a setting that Unreal keeps: the choices it has, the present one, and a new one */
    virtual std::vector<std::string> choices(const std::string& setting) = 0;
    virtual int choice(const std::string& setting) = 0;
    virtual void choose(const std::string& setting, int index) = 0;
    // online
    virtual void connectParty(const std::string& address, const std::string& name, const std::string& password) = 0;
    virtual void leaveParty() = 0;
    virtual void signIn(const std::string& email, const std::string& password, const std::string& code) = 0;
    virtual void signInWithCode(const std::string& recoveryCode) = 0;
    virtual void signOut() = 0;
    virtual std::string clipboard() = 0;
};

/** what the player owns and chose; saved as Saved/OpenGrid/menu.json */
struct Profile
{
    std::string name = "Driver", city = "tokyo", car = "vela_gt", language = "en";
    int xp = 0, credits = 45000;
    std::vector<std::string> bought;
    std::map<std::string, Json> looks;                      // by car
    std::map<std::string, double> records;                  // "tokyo:3" (city and laps): seconds
    std::vector<Json> history;                              // newest first, at most 50
    DrivingHelp help;
    RaceSetup race;
    bool reduceMotion = false;
    int uiScale = 1;                                        // index into UiScales
    int volume = 10, engineVolume = 10;                     // tenths
    std::string partyAddress, partyPassword;                // the password is not saved
};
constexpr float UiScales[] = {0.9f, 1.0f, 1.1f, 1.2f};

int xpToNext(int level);
int levelOf(int xp);
/** experience still missing for the next level, and how far this one is, 0..1 */
int xpMissing(int xp, float& outDone);
std::string number(long long value);                        // 45,000
std::string clock(double seconds);                          // 1:43.208

class Ui
{
public:
    explicit Ui(Host& inHost);

    /** lists (menu.json) and the saved profile; false when the lists are missing (the menu then says so) */
    bool load(const std::string& menuJson, const std::string& savedJson);

    void open(Screen screen);                               // a new stack with this screen only
    void push(Screen screen);
    void back();
    Screen screen() const { return m_stack.empty() ? Screen::None : m_stack.back(); }
    bool visible() const { return !m_stack.empty(); }
    void setInGame(bool inGame, bool racing) { m_inGame = inGame; m_racing = racing; }

    // input
    void press(Key key, Device device);
    void type(char32_t letter);
    void pointer(float x, float y, bool moved);
    void click();
    void wheel(float steps);
    /** letters go into a field, so the keyboard shortcuts of the menu are off */
    bool typing() const { return m_edit.active; }

    /** builds the screen for this moment; w and h are the window in pixels, the drawing list is in design units */
    const std::vector<DrawCmd>& frame(double seconds, float w, float h);
    float scale() const { return m_scale; }

    // news from the game
    void loading(const std::string& city, float progress);
    void results(const RaceResult& result);
    void readout(const Readout& state) { m_readout = state; }
    void party(const PartyState& state) { m_party = state; }
    void account(const Account& state, const std::string& message) { m_account = state; m_accountNote = message; }
    void toast(const std::string& text, bool warning);

    Profile& profile() { return m_profile; }
    const std::vector<CityInfo>& cities() const { return m_cities; }
    const std::vector<CarInfo>& cars() const { return m_cars; }
    const CityInfo* city(const std::string& id) const;
    const CarInfo* car(const std::string& id) const;
    bool owns(const CarInfo& info) const;
    std::string look(const std::string& carId) const;
    /** a text in the chosen language; the English text is the key */
    std::string tr(const char* english) const;
    std::string tr(const std::string& english) const { return tr(english.c_str()); }
    std::string tr(const char* english, const std::string& a, const std::string& b = std::string()) const;
    void saveNow();
    /** for tests: the entries of the last frame */
    struct Hit { std::string label; float x, y, w, h; int row; int part; bool focused; };
    const std::vector<Hit>& hits() const { return m_hits; }

private:
    struct Edit { bool active = false; std::string id, value; bool secret = false; std::function<void(const std::string&)> done; };
    struct Dialog { bool open = false; std::string title, text, yes; std::function<void()> action; int focus = 1; };
    struct Prompt { Key key; std::string text; };
    struct View { int row = 0; int column = 0; float scroll = 0.0f; };

    // drawing (OpenGridUiCore.cpp)
    void box(float x, float y, float w, float h, Color color);
    void gradient(float x, float y, float w, float h, Color from, Color to, bool vertical);
    float text(Font font, float size, float x, float baseline, const std::string& s, Color color, float maxWidth = 0.0f);
    void textRight(Font font, float size, float right, float baseline, const std::string& s, Color color);
    /** wraps at the width; returns the baseline after the last line */
    float paragraph(Font font, float size, float x, float baseline, float width, const std::string& s, Color color, float lineHeight = 0.0f);
    void lines(std::vector<float> points, float width, Color color);
    void backdrop(const std::string& path);                 // full screen, fades over from the one before
    bool backdropShown(const std::string& path) const { return m_backdrop == path; }
    float width(Font font, float size, const std::string& s) const;
    std::string fit(Font font, float size, const std::string& s, float maxWidth) const;
    void shade(float left, float right, float top, float bottom, float all = 0.0f);
    /** how a street grid lies on the screen, and the part of the screen it may use */
    struct Placing { float scale = 1.0f, x = 0.0f, y = 0.0f, left = 0.0f, top = 0.0f, right = 0.0f, bottom = 0.0f; };
    static Placing wholeCity(const StreetGrid& grid, float x, float y, float w, float h, float align);
    static Placing aroundRoute(const StreetGrid& grid, float x, float y, float w, float h);
    void streets(const StreetGrid& grid, const Placing& at, float drawn, float strength, bool withRoute);
    void header(const std::string& title, bool withProfile = true);
    void prompts();

    // entries: every one takes the next row number; the return value says that it was pressed
    bool area(const std::string& label, float x, float y, float w, float h, int row, int part = 0);
    bool focusedRow(int row) const { return !m_dialog.open && row == m_view.row; }
    void focusBar(float x, float top, float h);
    bool entry(int row, float x, float baseline, const std::string& label, bool enabled = true, const std::string& note = std::string());
    /** name on the left, value on the right; left and right change it. Returns -1, 0 or +1 */
    int option(int row, float x, float baseline, float w, const std::string& name, const std::string& value, bool enabled = true);
    void field(int row, float x, float baseline, float w, const std::string& name, const std::string& id, const std::string& value, bool secret, std::function<void(const std::string&)> done);
    /** a row of names from left to right with one in focus; true when the choice moved */
    bool strip(int row, float x, float baseline, float w, const std::vector<std::string>& names, int& pick, int marked = -1, Font font = Font::Medium, float size = 24.0f);
    void chevron(float x, float middle, bool right, Color color);
    void fact(float x, float baseline, float w, const std::string& name, const std::string& value, Color valueColor);
    bool action(int row, float x, float y, const std::string& label, bool enabled = true);
    bool pressed(Key key) const { return m_key == static_cast<int>(key) && !m_used; }
    void moveRows(int count);
    float ease(const char* id, float target, float seconds);
    void prompt(Key key, const std::string& what) { m_prompts.push_back({key, what}); }
    void ask(const std::string& title, const std::string& what, const std::string& yes, std::function<void()> action);
    void editField(const std::string& id, const std::string& value, bool secret, std::function<void(const std::string&)> done);
    const StreetGrid& grid(const std::string& cityId);
    void loadLanguage();

    // screens (OpenGridUiScreens.cpp)
    void screenHome();
    void screenCities();
    void screenRace();
    void screenGarage();
    void screenMarket();
    void screenMultiplayer();
    void screenCareer();
    void screenSettings();
    void screenPause();
    void screenResults();
    void screenLoading();
    void drawReadout();
    void dialog();
    void startDrive(const std::string& cityId);
    void showCurrentCar();
    void finishedRace();
    void settingRow(int& row, float x, float& y, float w, const char* id, const char* name, const char* help, std::string& outHelp);

    Host& m_host;
    std::vector<CityInfo> m_cities;
    std::vector<CarInfo> m_cars;
    std::vector<GarageTab> m_garage;
    Json m_stock;
    std::string m_starter;
    bool m_listsFound = false;
    Profile m_profile;
    Json m_words;
    std::map<std::string, StreetGrid> m_grids;

    std::vector<Screen> m_stack;
    std::map<int, View> m_views;                            // where the focus was, for the way back
    View m_view;
    bool m_inGame = false, m_racing = false;
    Edit m_edit;
    Dialog m_dialog;
    PartyState m_party;
    Account m_account;
    std::string m_accountNote;
    std::string m_mail, m_password, m_code, m_recovery;     // while they are typed, never saved
    RaceResult m_result;
    Readout m_readout;
    double m_started = -10.0;                               // when the countdown of this race ended
    double m_oldRecord = 0.0;
    bool m_newRecord = false;
    std::string m_loadingCity;
    float m_loadingDone = 0.0f;
    std::string m_toast;
    bool m_toastWarning = false;
    double m_toastUntil = 0.0;

    // the frame that is being built
    std::vector<DrawCmd> m_list;
    std::vector<Hit> m_hits, m_nextHits;
    std::vector<Prompt> m_prompts;
    float m_w = 1920.0f, m_h = 1080.0f, m_scale = 1.0f;
    float m_alpha = 1.0f, m_shift = 0.0f;                   // content that is still coming in
    double m_now = 0.0, m_opened = 0.0, m_gridStart = 0.0;
    float m_delta = 0.0f;
    std::string m_gridCity;
    int m_key = -1;                                         // the key of this frame
    bool m_used = false;
    std::vector<int> m_keys;                                // waiting: one is used up per frame
    bool m_clicked = false, m_moved = false;
    int m_clickRow = -1000, m_clickPart = 0;
    float m_mouseX = -1.0f, m_mouseY = -1.0f;
    float m_wheel = 0.0f;
    Device m_device = Device::Keyboard;
    std::map<std::string, float> m_eased;
    std::string m_backdrop, m_backdropOld;                  // full-screen pictures: the present one and the one that fades away
    double m_backdropSince = 0.0;
    int m_settingsSection = 0;
    bool m_settingsInside = false;
    int m_garageTab = 0;
    std::map<std::string, int> m_garagePick;                // focused option by group key
    int m_marketCar = 0;
    int m_careerPage = 0;
    std::string m_shownCar;                                 // the last car and look given to the Host
};
} // namespace ogui
