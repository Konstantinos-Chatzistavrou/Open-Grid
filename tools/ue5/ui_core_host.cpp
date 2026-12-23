// Apache-2.0: the Unreal menu without Unreal. Wraps ue5/Source/OpenGrid/UI/OpenGridUiCore for ui_core.py: plain C functions,
// a host that answers from a small JSON text and writes down what the menu asked for. Not part of the game.
#include "../../ue5/Source/OpenGrid/UI/OpenGridUiCore.h"

#include <fstream>
#include <sstream>

using namespace ogui;

namespace
{
using WidthCall = float (*)(int font, float size, const char* text);

struct TestHost final : Host
{
    WidthCall measure = nullptr;
    std::string content;        // folder that stands for Content/UI
    Json world;                 // cities, cars, parts: a list, or true for all; choices: {setting: {values, index}}
    std::string log, saved, clip;

    void note(const std::string& s) { log += s + "\n"; }
    static bool listed(const Json& list, const std::string& id)
    {
        if (list.kind == Json::Kind::Bool) return list.truth();
        for (const Json& v : list.items) if (v.text == id) return true;
        return false;
    }
    float textWidth(Font font, float size, const std::string& text) override { return measure(static_cast<int>(font), size, text.c_str()); }
    PictureState pictureState(const std::string& path) override { return std::ifstream(content + "/" + path).good() ? PictureState::Ready : PictureState::Missing; }
    bool readFile(const std::string& path, std::string& out) override
    {
        std::ifstream file(content + "/" + path, std::ios::binary);
        if (!file) return false;
        std::ostringstream all;
        all << file.rdbuf();
        out = all.str();
        return true;
    }
    void save(const std::string& json) override { saved = json; }
    bool cityBuilt(const std::string& id) override { return listed(world["cities"], id); }
    bool carBuilt(const std::string& id) override { return listed(world["cars"], id); }
    bool partBuilt(const std::string&, const std::string&, const std::string& part) override { return listed(world["parts"], part); }
    void showCar(const CarInfo& car, const std::string& look) override { note("showCar " + car.id + " " + look); }
    void drive(const std::string& city) override { note("drive " + city); }
    void race(const RaceSetup& s) override { note("race " + s.city + " " + std::to_string(s.laps) + " " + std::to_string(s.weather)); }
    void resume() override { note("resume"); }
    void restart() override { note("restart"); }
    void leave() override { note("leave"); }
    void quit() override { note("quit"); }
    void openLink(const std::string& url) override { note("link " + url); }
    void applyHelp(const DrivingHelp& h) override { note("help " + std::to_string(h.abs) + std::to_string(h.traction) + std::to_string(h.stability) + std::to_string(h.automatic) + std::to_string(h.steering)); }
    std::vector<std::string> choices(const std::string& id) override
    {
        std::vector<std::string> out;
        for (const Json& v : world["choices"][id]["values"].items) out.push_back(v.text);
        return out;
    }
    int choice(const std::string& id) override { return world["choices"][id]["index"].whole(); }
    void choose(const std::string& id, int index) override { note("choose " + id + " " + std::to_string(index)); }
    void connectParty(const std::string& a, const std::string& n, const std::string& p) override { note("connect " + a + " " + n + " " + p); }
    void leaveParty() override { note("leaveParty"); }
    void signIn(const std::string& m, const std::string& p, const std::string& c) override { note("signIn " + m + " " + p + " " + c); }
    void signInWithCode(const std::string& c) override { note("code " + c); }
    void signOut() override { note("signOut"); }
    std::string clipboard() override { return clip; }
};

struct Session { TestHost host; Ui ui{host}; std::string out; };

Json listOf(const Color& c) { Json j = Json::array(); for (const float v : {c.r, c.g, c.b, c.a}) j.push(static_cast<double>(v)); return j; }
} // namespace

extern "C"
{
Session* ui_new(WidthCall measure, const char* content, const char* world) { auto* s = new Session; s->host.measure = measure; s->host.content = content; s->host.world = Json::parse(world); return s; }
void ui_free(Session* s) { delete s; }
int ui_load(Session* s, const char* menu, const char* saved) { return s->ui.load(menu, saved) ? 1 : 0; }
void ui_open(Session* s, int screen) { s->ui.open(static_cast<Screen>(screen)); }
void ui_push(Session* s, int screen) { s->ui.push(static_cast<Screen>(screen)); }
int ui_screen(Session* s) { return static_cast<int>(s->ui.screen()); }
int ui_typing(Session* s) { return s->ui.typing() ? 1 : 0; }
void ui_press(Session* s, int key, int gamepad) { s->ui.press(static_cast<Key>(key), gamepad ? Device::Gamepad : Device::Keyboard); }
void ui_type(Session* s, unsigned letter) { s->ui.type(static_cast<char32_t>(letter)); }
void ui_pointer(Session* s, float x, float y, int click) { s->ui.pointer(x, y, true); if (click) s->ui.click(); }
void ui_ingame(Session* s, int inGame, int racing) { s->ui.setInGame(inGame != 0, racing != 0); }
void ui_clip(Session* s, const char* text) { s->host.clip = text; }
void ui_loading(Session* s, const char* city, float progress) { s->ui.loading(city, progress); }
void ui_results(Session* s, const char* json)
{
    const Json j = Json::parse(json);
    RaceResult r;
    r.place = j["place"].whole(1); r.seconds = j["seconds"].num(); r.bestLap = j["bestLap"].num(); r.xp = j["xp"].whole(); r.credits = j["credits"].whole();
    for (const Json& row : j["rows"].items) r.rows.push_back({row["name"].str(), row["seconds"].num(), 0.0, row["finished"].truth(true), row["you"].truth()});
    s->ui.results(r);
}
void ui_readout(Session* s, const char* json)
{
    const Json v = Json::parse(json);
    Readout r;
    r.shown = true; r.kmh = v["kmh"].whole(); r.gear = v["gear"].text; r.racing = v["racing"].truth();
    r.countdown = v["countdown"].number; r.time = v["time"].number; r.last = v["last"].number; r.best = v["best"].number; r.lap = v["lap"].whole(1); r.laps = v["laps"].whole(1);
    s->ui.readout(r);
}
void ui_party(Session* s, const char* json)
{
    const Json j = Json::parse(json);
    PartyState p;
    p.link = static_cast<PartyState::Link>(j["link"].whole()); p.leader = j["leader"].truth(); p.city = j["city"].str(); p.note = j["note"].str();
    for (const Json& m : j["members"].items) p.members.push_back({m["name"].str(), m["car"].str(), m["leader"].truth(), m["you"].truth(), m["ready"].truth()});
    s->ui.party(p);
}
void ui_account(Session* s, const char* json)
{
    const Json j = Json::parse(json);
    Account a;
    a.signedIn = j["signedIn"].truth(); a.name = j["name"].str(); a.licence = j["licence"].str(); a.xp = j["xp"].whole(); a.credits = j["credits"].whole(); a.rating = j["rating"].num(); a.safety = j["safety"].num();
    s->ui.account(a, j["note"].str());
}
/** what the host was asked for since the last call */
const char* ui_log(Session* s) { s->out = s->host.log; s->host.log.clear(); return s->out.c_str(); }
const char* ui_saved(Session* s) { return s->host.saved.c_str(); }
const char* ui_frame(Session* s, double seconds, float w, float h)
{
    Json list = Json::array();
    for (const DrawCmd& c : s->ui.frame(seconds, w, h))
    {
        Json j = Json::object();
        j.set("op", static_cast<int>(c.op)); j.set("r", Json::array());
        for (const float v : {c.x, c.y, c.w, c.h}) j.items.back().push(static_cast<double>(v));
        j.set("c", listOf(c.color));
        if (c.op == DrawCmd::Op::Gradient) { j.set("c2", listOf(c.color2)); j.set("v", c.vertical); }
        if (c.op == DrawCmd::Op::Text) { j.set("f", static_cast<int>(c.font)); j.set("s", static_cast<double>(c.size)); }
        if (c.op == DrawCmd::Op::Lines) { j.set("s", static_cast<double>(c.size)); Json p = Json::array(); for (const float v : c.points) p.push(static_cast<double>(v)); j.set("p", p); }
        if (!c.text.empty()) j.set("t", c.text);
        list.push(std::move(j));
    }
    Json hits = Json::array();
    for (const Ui::Hit& hit : s->ui.hits())
    {
        Json j = Json::object();
        j.set("label", hit.label); j.set("row", hit.row); j.set("part", hit.part); j.set("focused", hit.focused); j.set("r", Json::array());
        for (const float v : {hit.x, hit.y, hit.w, hit.h}) j.items.back().push(static_cast<double>(v));
        hits.push(std::move(j));
    }
    Json out = Json::object();
    out.set("scale", static_cast<double>(s->ui.scale())); out.set("list", std::move(list)); out.set("hits", std::move(hits));
    s->out = out.print();
    return s->out.c_str();
}
}
