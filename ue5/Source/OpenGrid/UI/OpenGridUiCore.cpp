// Apache-2.0: focus, keys, mouse, drawing helpers and the saved profile. The screens are in OpenGridUiScreens.cpp.
#include "OpenGridUiCore.h"

#include <cmath>
#include <cstdio>

namespace ogui
{
namespace
{
constexpr int NoRow = -1000, PromptRow = -1, DialogRow = 900;

float uiClamp(float v, float low, float high) { return v < low ? low : v > high ? high : v; }
float uiSmooth(float t) { t = uiClamp(t, 0.0f, 1.0f); return t * t * (3.0f - 2.0f * t); }

/** Japanese letters are not in Barlow; UTF-8 lead bytes E3 to E9 and EF are kana, kanji and full-width signs */
bool isWide(unsigned char lead) { return (lead >= 0xE3 && lead <= 0xE9) || lead == 0xEF; }
Font fontFor(Font font, const std::string& s)
{
    for (const char c : s) if (isWide(static_cast<unsigned char>(c))) return Font::Japanese;
    return font;
}
std::size_t letterBytes(unsigned char lead) { return lead < 0x80 ? 1u : lead < 0xE0 ? 2u : lead < 0xF0 ? 3u : 4u; }
void dropLetter(std::string& s)
{
    while (!s.empty())
    {
        const unsigned char last = static_cast<unsigned char>(s.back());
        s.pop_back();
        if ((last & 0xC0) != 0x80) return;
    }
}
} // namespace

// ---------------------------------------------------------------------------------------------------- numbers

int xpToNext(int level)     // web/src/progression.ts
{
    return static_cast<int>(std::lround(1000.0 * std::pow(static_cast<double>(level), 1.25) / 50.0)) * 50;
}
int levelOf(int xp)
{
    int level = 1;
    while (level < 50 && xp >= xpToNext(level)) xp -= xpToNext(level++);
    return level;
}
int xpMissing(int xp, float& outDone)
{
    int level = 1;
    while (level < 50 && xp >= xpToNext(level)) xp -= xpToNext(level++);
    outDone = level >= 50 ? 1.0f : static_cast<float>(xp) / static_cast<float>(xpToNext(level));
    return level >= 50 ? 0 : xpToNext(level) - xp;
}
std::string number(long long value)
{
    std::string digits = std::to_string(value < 0 ? -value : value);
    for (std::size_t i = digits.size(); i > 3; i -= 3) digits.insert(i - 3, ",");
    return value < 0 ? "-" + digits : digits;
}
std::string clock(double seconds)
{
    if (!(seconds > 0.0)) return "-";
    const long long ms = static_cast<long long>(seconds * 1000.0 + 0.5);
    char out[48];
    std::snprintf(out, sizeof(out), "%lld:%02lld.%03lld", ms / 60000, ms / 1000 % 60, ms % 1000);
    return out;
}

// ---------------------------------------------------------------------------------------------------- street grids

StreetGrid StreetGrid::parse(const Json& file)
{
    StreetGrid out;
    if (!file["roads"].isArray() || file["size"].size() != 2) return out;
    out.km = file["km"].num();
    out.width = static_cast<float>(file["size"].at(0).num());
    out.height = static_cast<float>(file["size"].at(1).num());
    if (!(out.width > 0.0f) || !(out.height > 0.0f)) return out;
    const auto line = [](const Json& from) {
        std::vector<float> points;
        points.reserve(from.size());
        for (const Json& v : from.items) points.push_back(static_cast<float>(v.num()));
        if (points.size() % 2 != 0) points.pop_back();
        return points;
    };
    for (const Json& item : file["roads"].items)
    {
        Road road;
        road.kind = item.at(0).whole(2);
        road.kind = road.kind < 0 ? 0 : road.kind > 2 ? 2 : road.kind;
        road.points = line(item.at(1));
        if (road.points.size() < 4) continue;
        for (std::size_t i = 2; i + 1 < road.points.size(); i += 2) road.length += std::hypot(road.points[i] - road.points[i - 2], road.points[i + 1] - road.points[i - 1]);
        out.total += road.length;
        out.roads.push_back(std::move(road));
    }
    for (const Json& item : file["water"].items) if (item.size() >= 4) out.water.push_back(line(item));
    out.route = line(file["route"]);
    out.valid = !out.roads.empty();
    return out;
}

const StreetGrid& Ui::grid(const std::string& cityId)
{
    const auto found = m_grids.find(cityId);
    if (found != m_grids.end()) return found->second;
    std::string file;
    StreetGrid read;
    if (m_host.readFile("Grids/" + cityId + ".json", file)) read = StreetGrid::parse(Json::parse(file));
    return m_grids.emplace(cityId, std::move(read)).first->second;
}

// ---------------------------------------------------------------------------------------------------- lists and profile

Ui::Ui(Host& inHost) : m_host(inHost) {}

bool Ui::load(const std::string& menuJson, const std::string& savedJson)
{
    const Json menu = Json::parse(menuJson);
    for (const Json& c : menu["cities"].items)
    {
        CityInfo info;
        info.id = c["id"].str(); info.name = c["name"].str(); info.district = c["district"].str(); info.country = c["country"].str();
        info.blurb = c["blurb"].str(); info.route = c["route"].str(); info.routeKm = c["routeKm"].num(); info.leftHand = c["drive"].str() == "left";
        if (!info.id.empty()) m_cities.push_back(std::move(info));
    }
    for (const Json& c : menu["cars"].items)
    {
        CarInfo info;
        info.id = c["id"].str(); info.name = c["name"].str(); info.brand = c["brand"].str(); info.tag = c["tag"].str(); info.config = c["config"].str();
        info.paint = c["paint"].str("#c0160f"); info.layout = c["layout"].str(); info.engine = c["engine"].str();
        info.price = c["price"].whole(); info.level = c["level"].whole(1); info.hp = c["hp"].whole(); info.kg = c["kg"].whole(); info.vmax = c["vmax"].whole();
        info.grip = c["grip"].num(); info.accel = c["accel"].num(); info.downforce = c["downforce"].num();
        if (!info.id.empty()) m_cars.push_back(std::move(info));
    }
    for (const Json& t : menu["garage"].items)
    {
        GarageTab tab;
        tab.id = t["id"].str(); tab.name = t["name"].str();
        for (const Json& g : t["groups"].items)
        {
            GarageGroup group;
            group.key = g["key"].str(); group.name = g["name"].str(); group.kind = g["kind"].str();
            for (const Json& o : g["options"].items) group.options.push_back({o["id"].str(), o["name"].str(), o["set"]});
            tab.groups.push_back(std::move(group));
        }
        m_garage.push_back(std::move(tab));
    }
    m_stock = menu["stock"];
    m_starter = menu["starter"].str("vela_gt");
    m_listsFound = !m_cities.empty() && !m_cars.empty();

    const Json saved = Json::parse(savedJson);
    Profile& p = m_profile;
    p.name = saved["name"].str(p.name.c_str());
    if (p.name.empty() || p.name.size() > 60) p.name = "Driver";
    p.city = saved["city"].str(p.city.c_str());
    p.car = saved["car"].str(p.car.c_str());
    p.language = saved["language"].str(p.language.c_str());
    p.xp = saved["xp"].whole(p.xp);
    p.credits = saved["credits"].whole(p.credits);
    p.xp = p.xp < 0 ? 0 : p.xp;
    for (const Json& id : saved["bought"].items) p.bought.push_back(id.str());
    for (std::size_t i = 0; i < saved["looks"].keys.size(); ++i) p.looks[saved["looks"].keys[i]] = saved["looks"].items[i];
    for (std::size_t i = 0; i < saved["records"].keys.size(); ++i) p.records[saved["records"].keys[i]] = saved["records"].items[i].num();
    for (const Json& h : saved["history"].items) if (p.history.size() < 50) p.history.push_back(h);
    const Json& help = saved["help"];
    p.help.abs = help["abs"].truth(p.help.abs); p.help.traction = help["traction"].truth(p.help.traction); p.help.stability = help["stability"].truth(p.help.stability);
    p.help.automatic = help["automatic"].truth(p.help.automatic); p.help.steering = help["steering"].whole(p.help.steering);
    if (p.help.steering < 0 || p.help.steering > 2) p.help.steering = 1;
    p.race.laps = saved["laps"].whole(p.race.laps); p.race.weather = saved["weather"].whole(p.race.weather);
    if (p.race.laps < 1 || p.race.laps > 10) p.race.laps = 3;
    if (p.race.weather < 0 || p.race.weather > 5) p.race.weather = 0;
    p.reduceMotion = saved["reduceMotion"].truth();
    p.uiScale = saved["uiScale"].whole(1);
    p.uiScale = p.uiScale < 0 || p.uiScale > 3 ? 1 : p.uiScale;
    p.volume = saved["volume"].whole(10); p.engineVolume = saved["engineVolume"].whole(10);
    p.volume = p.volume < 0 || p.volume > 10 ? 10 : p.volume;
    p.engineVolume = p.engineVolume < 0 || p.engineVolume > 10 ? 10 : p.engineVolume;
    p.partyAddress = saved["partyAddress"].str();
    if (m_listsFound)
    {
        if (!city(p.city)) p.city = m_cities.front().id;
        const CarInfo* mine = car(p.car);
        if (!mine || !owns(*mine)) p.car = car(m_starter) ? m_starter : m_cars.front().id;
    }
    loadLanguage();
    m_host.applyHelp(p.help);
    return m_listsFound;
}

void Ui::saveNow()
{
    const Profile& p = m_profile;
    Json out = Json::object();
    out.set("v", 1); out.set("name", p.name); out.set("city", p.city); out.set("car", p.car); out.set("language", p.language);
    out.set("xp", p.xp); out.set("credits", p.credits);
    Json bought = Json::array(), history = Json::array(), looks = Json::object(), records = Json::object(), help = Json::object();
    for (const std::string& id : p.bought) bought.push(id);
    for (const Json& h : p.history) history.push(h);
    for (const auto& [id, look] : p.looks) looks.set(id, look);
    for (const auto& [id, seconds] : p.records) records.set(id, seconds);
    help.set("abs", p.help.abs); help.set("traction", p.help.traction); help.set("stability", p.help.stability); help.set("automatic", p.help.automatic); help.set("steering", p.help.steering);
    out.set("bought", bought); out.set("looks", looks); out.set("records", records); out.set("history", history); out.set("help", help);
    out.set("laps", p.race.laps); out.set("weather", p.race.weather); out.set("reduceMotion", p.reduceMotion); out.set("uiScale", p.uiScale);
    out.set("volume", p.volume); out.set("engineVolume", p.engineVolume); out.set("partyAddress", p.partyAddress);
    m_host.save(out.print());
}

const CityInfo* Ui::city(const std::string& id) const
{
    for (const CityInfo& c : m_cities) if (c.id == id) return &c;
    return nullptr;
}
const CarInfo* Ui::car(const std::string& id) const
{
    for (const CarInfo& c : m_cars) if (c.id == id) return &c;
    return nullptr;
}
bool Ui::owns(const CarInfo& info) const
{
    if (info.id == m_starter || levelOf(m_profile.xp) >= info.level) return true;
    for (const std::string& id : m_profile.bought) if (id == info.id) return true;
    return false;
}
std::string Ui::look(const std::string& carId) const
{
    Json out = m_stock.isObject() ? m_stock : Json::object();
    if (const CarInfo* info = car(carId)) out.set("paint", info->paint);
    const auto own = m_profile.looks.find(carId);
    if (own != m_profile.looks.end()) for (std::size_t i = 0; i < own->second.keys.size(); ++i) out.set(own->second.keys[i], own->second.items[i]);
    return out.print();
}

void Ui::loadLanguage()
{
    m_words = Json();
    std::string file;
    if (m_profile.language != "en" && m_host.readFile("Text/" + m_profile.language + ".json", file)) m_words = Json::parse(file);
}
std::string Ui::tr(const char* english) const { return m_words[english].str(english); }
std::string Ui::tr(const char* english, const std::string& a, const std::string& b) const
{
    std::string out = tr(english);
    const auto fill = [&out](const char* mark, const std::string& with) {
        const std::size_t at = out.find(mark);
        if (at != std::string::npos) out.replace(at, 3, with);
    };
    fill("{0}", a);
    fill("{1}", b);
    return out;
}

// ---------------------------------------------------------------------------------------------------- screens and input

void Ui::open(Screen next)
{
    m_stack.clear();
    if (next == Screen::None) { m_edit.active = false; m_dialog.open = false; m_keys.clear(); return; }
    m_views.clear();
    push(next);
}
void Ui::push(Screen next)
{
    if (!m_stack.empty()) m_views[static_cast<int>(m_stack.back())] = m_view;
    m_stack.push_back(next);
    m_view = View();
    if (next == Screen::Cities) for (std::size_t i = 0; i < m_cities.size(); ++i) if (m_cities[i].id == m_profile.city) m_view.row = static_cast<int>(i);
    if (next == Screen::Market) for (std::size_t i = 0; i < m_cars.size(); ++i) if (m_cars[i].id == m_profile.car) m_marketCar = static_cast<int>(i);
    if (next == Screen::Garage) { m_garagePick.clear(); m_garageTab = 0; }
    if (next == Screen::Settings) m_settingsInside = false;
    m_opened = m_now; m_gridCity.clear(); m_eased.clear(); m_hits.clear(); m_edit.active = false; m_dialog.open = false;
}
void Ui::back()
{
    if (m_stack.size() < 2) return;
    m_stack.pop_back();
    m_view = m_views[static_cast<int>(m_stack.back())];
    m_opened = m_now; m_gridCity.clear(); m_eased.clear(); m_hits.clear(); m_edit.active = false; m_dialog.open = false;
}

void Ui::press(Key key, Device device)
{
    m_device = device;
    if (m_edit.active)
    {
        if (key == Key::Erase) { dropLetter(m_edit.value); return; }
        if (key == Key::Paste) { for (const char c : m_host.clipboard()) if (static_cast<unsigned char>(c) >= 32 && m_edit.value.size() < 250) m_edit.value += c; return; }
        if (key == Key::Left || key == Key::Right) return;
        const Edit finished = m_edit;
        m_edit = Edit();
        if (key == Key::Back) return;
        finished.done(finished.value);
        if (key == Key::Accept) return;
    }
    if (key == Key::Erase || key == Key::Paste) return;
    if (m_keys.size() < 8) m_keys.push_back(static_cast<int>(key));
}
void Ui::type(char32_t letter)
{
    if (!m_edit.active || letter < 32 || letter == 127 || letter > 0x10FFFF || m_edit.value.size() > 246) return;
    const unsigned c = static_cast<unsigned>(letter);
    std::string& s = m_edit.value;
    if (c < 0x80) s += static_cast<char>(c);
    else if (c < 0x800) { s += static_cast<char>(0xC0 | (c >> 6)); s += static_cast<char>(0x80 | (c & 63)); }
    else if (c < 0x10000) { s += static_cast<char>(0xE0 | (c >> 12)); s += static_cast<char>(0x80 | ((c >> 6) & 63)); s += static_cast<char>(0x80 | (c & 63)); }
    else { s += static_cast<char>(0xF0 | (c >> 18)); s += static_cast<char>(0x80 | ((c >> 12) & 63)); s += static_cast<char>(0x80 | ((c >> 6) & 63)); s += static_cast<char>(0x80 | (c & 63)); }
}
void Ui::pointer(float x, float y, bool moved)
{
    m_mouseX = x / m_scale;
    m_mouseY = y / m_scale;
    m_moved = m_moved || moved;
}
void Ui::click() { m_clicked = true; m_device = Device::Keyboard; }
void Ui::wheel(float steps) { m_wheel += steps; }

void Ui::toast(const std::string& what, bool warning) { m_toast = what; m_toastWarning = warning; m_toastUntil = m_now + 5.0; }
void Ui::loading(const std::string& cityId, float progress)
{
    m_loadingCity = cityId;
    m_loadingDone = uiClamp(progress, 0.0f, 1.0f);
    if (screen() != Screen::Loading) open(Screen::Loading);
}
void Ui::results(const RaceResult& result)
{
    m_result = result;
    if (m_result.rows.size() < 2) m_result.credits = 0;     // a race driven alone pays experience only
    finishedRace();
    open(Screen::Results);
}

const std::vector<DrawCmd>& Ui::frame(double seconds, float w, float h)
{
    m_delta = uiClamp(static_cast<float>(seconds - m_now), 0.0f, 0.1f);
    m_now = seconds;
    const float byHeight = h / tok::Height, byWidth = w / tok::MinWidth;
    m_scale = (byHeight < byWidth ? byHeight : byWidth) * UiScales[m_profile.uiScale];
    if (!(m_scale > 0.05f)) m_scale = 0.05f;
    m_w = w / m_scale;
    m_h = h / m_scale;
    m_list.clear(); m_nextHits.clear(); m_prompts.clear();
    if (m_stack.empty())
    {
        m_keys.clear(); m_clicked = false; m_moved = false; m_wheel = 0.0f; m_alpha = 1.0f; m_shift = 0.0f;
        drawReadout();
        if (m_now < m_toastUntil && !m_toast.empty()) text(Font::Medium, tok::SizeBody, tok::MarginX, m_h - 40.0f, m_toast, m_toastWarning ? tok::Sodium : tok::Paint);
        return m_list;
    }

    m_key = -1; m_used = false; m_clickRow = NoRow;
    if (!m_keys.empty()) { m_key = m_keys.front(); m_keys.erase(m_keys.begin()); }
    if (m_moved || m_clicked)       // the mouse works on what the last frame showed
    {
        for (std::size_t i = m_hits.size(); i-- > 0;)
        {
            const Hit& hit = m_hits[i];
            if (m_mouseX < hit.x || m_mouseY < hit.y || m_mouseX > hit.x + hit.w || m_mouseY > hit.y + hit.h) continue;
            if (hit.row >= DialogRow) m_dialog.focus = hit.row - DialogRow;
            else if (hit.row >= 0) m_view.row = hit.row;
            if (m_clicked)
            {
                m_clickRow = hit.row; m_clickPart = hit.part;
                if (hit.row == PromptRow) { m_clickRow = NoRow; m_key = hit.part; }
            }
            break;
        }
    }
    if (m_key < 0 && std::fabs(m_wheel) >= 1.0f) { m_key = static_cast<int>(m_wheel > 0.0f ? Key::Up : Key::Down); m_wheel -= m_wheel > 0.0f ? 1.0f : -1.0f; }
    m_clicked = false; m_moved = false;

    const float in = m_profile.reduceMotion ? 1.0f : uiSmooth((static_cast<float>(m_now - m_opened) - tok::TextDelay) / tok::ScreenTime);
    m_alpha = in;
    m_shift = tok::TextMove * (1.0f - in);
    if (!m_listsFound)
    {
        m_list.push_back({DrawCmd::Op::Box, 0.0f, 0.0f, m_w, m_h, tok::Road, {}, false, Font::Regular, 0.0f, {}, {}});
        text(Font::Title, tok::SizeSection, tok::MarginX, 200.0f, "The menu data is missing", tok::Paint);
        paragraph(Font::Regular, tok::SizeBody, tok::MarginX, 250.0f, 760.0f, "Run: node tools/ue5/stage_ue5_data.mjs. It puts the lists of cities and cars into Content/OpenGridData. Escape starts driving without the menu.", tok::Dust);
        if (pressed(Key::Back) || pressed(Key::Accept)) m_host.resume();
        m_hits.swap(m_nextHits);
        return m_list;
    }
    if (m_dialog.open)          // behind a question the picture stays and the texts go
    {
        const int kept = m_key, clicked = m_clickRow;
        m_key = -1; m_clickRow = NoRow; m_alpha = 0.0f;
        switch (screen())
        {
        case Screen::Market: screenMarket(); break;
        case Screen::Pause: screenPause(); break;
        default: screenHome(); break;
        }
        m_nextHits.clear(); m_prompts.clear();
        m_key = kept; m_clickRow = clicked; m_alpha = 1.0f; m_shift = 0.0f;
        dialog();
    }
    else
    {
        switch (screen())
        {
        case Screen::Home: screenHome(); break;
        case Screen::Cities: screenCities(); break;
        case Screen::Race: screenRace(); break;
        case Screen::Garage: screenGarage(); break;
        case Screen::Market: screenMarket(); break;
        case Screen::Multiplayer: screenMultiplayer(); break;
        case Screen::Career: screenCareer(); break;
        case Screen::Settings: screenSettings(); break;
        case Screen::Pause: screenPause(); break;
        case Screen::Results: screenResults(); break;
        case Screen::Loading: screenLoading(); break;
        case Screen::None: break;
        }
    }
    m_alpha = 1.0f; m_shift = 0.0f;
    if (screen() != Screen::Loading) prompts();
    if (m_now < m_toastUntil && !m_toast.empty()) textRight(Font::Medium, tok::SizeBody, m_w - tok::MarginX, m_h - 40.0f, m_toast, m_toastWarning ? tok::Sodium : tok::Paint);
    m_hits.swap(m_nextHits);
    return m_list;
}

// ---------------------------------------------------------------------------------------------------- drawing

void Ui::box(float x, float y, float w, float h, Color color)
{
    if (w <= 0.0f || h <= 0.0f || color.a <= 0.0f) return;
    DrawCmd c;
    c.op = DrawCmd::Op::Box; c.x = x + m_shift; c.y = y; c.w = w; c.h = h; c.color = color.alpha(m_alpha);
    m_list.push_back(std::move(c));
}
void Ui::gradient(float x, float y, float w, float h, Color from, Color to, bool vertical)
{
    DrawCmd c;
    c.op = DrawCmd::Op::Gradient; c.x = x; c.y = y; c.w = w; c.h = h; c.color = from; c.color2 = to; c.vertical = vertical;
    m_list.push_back(std::move(c));
}
float Ui::width(Font font, float size, const std::string& s) const { return s.empty() ? 0.0f : m_host.textWidth(fontFor(font, s), size, s); }
std::string Ui::fit(Font font, float size, const std::string& s, float maxWidth) const
{
    if (maxWidth <= 0.0f || width(font, size, s) <= maxWidth) return s;
    std::string cut = s;
    while (!cut.empty() && width(font, size, cut + "...") > maxWidth) dropLetter(cut);
    while (!cut.empty() && cut.back() == ' ') cut.pop_back();
    return cut + "...";
}
float Ui::text(Font font, float size, float x, float baseline, const std::string& s, Color color, float maxWidth)
{
    if (s.empty()) return 0.0f;
    DrawCmd c;
    c.op = DrawCmd::Op::Text; c.x = x + m_shift; c.y = baseline; c.size = size; c.color = color.alpha(m_alpha);
    c.text = fit(font, size, s, maxWidth);
    c.font = fontFor(font, c.text);
    c.w = m_host.textWidth(c.font, size, c.text);
    const float drawn = c.w;
    if (c.color.a > 0.0f) m_list.push_back(std::move(c));
    return drawn;
}
void Ui::textRight(Font font, float size, float right, float baseline, const std::string& s, Color color) { text(font, size, right - width(font, size, s), baseline, s, color); }

float Ui::paragraph(Font font, float size, float x, float baseline, float maxWidth, const std::string& s, Color color, float lineHeight)
{
    if (lineHeight <= 0.0f) lineHeight = size * 1.4f;
    std::string line, word;
    const auto flush = [&](bool space) {
        if (word.empty()) return;
        const std::string joined = line.empty() ? word : line + (space ? " " : "") + word;
        if (!line.empty() && width(font, size, joined) > maxWidth) { text(font, size, x, baseline, line, color); baseline += lineHeight; line = word; }
        else line = joined;
        word.clear();
    };
    bool space = false;             // a space stood before the word
    for (std::size_t i = 0; i < s.size();)
    {
        const std::size_t n = letterBytes(static_cast<unsigned char>(s[i]));
        if (s[i] == ' ') { flush(space); space = true; ++i; continue; }
        const std::string letter = s.substr(i, n);
        i += n;
        if (!isWide(static_cast<unsigned char>(letter[0]))) { word += letter; continue; }
        // Japanese may break before every letter, except before a full stop or a comma
        if (letter == "\xE3\x80\x82" || letter == "\xE3\x80\x81") { line += word + letter; word.clear(); continue; }
        flush(space);
        space = false;
        word = letter;
        flush(false);
    }
    flush(space);
    if (!line.empty()) { text(font, size, x, baseline, line, color); baseline += lineHeight; }
    return baseline;
}
void Ui::lines(std::vector<float> points, float lineWidth, Color color)
{
    if (points.size() < 4 || color.a * m_alpha <= 0.0f) return;
    DrawCmd c;
    c.op = DrawCmd::Op::Lines; c.size = lineWidth; c.color = color.alpha(m_alpha); c.points = std::move(points);
    m_list.push_back(std::move(c));
}
void Ui::chevron(float x, float middle, bool right, Color color)
{
    const float d = right ? 7.0f : -7.0f;
    lines({x - d * 0.5f + m_shift, middle - 7.0f, x + d * 0.5f + m_shift, middle, x - d * 0.5f + m_shift, middle + 7.0f}, 2.5f, color);
}

void Ui::backdrop(const std::string& path)
{
    std::string wanted = path;
    if (!path.empty())
    {
        const Host::PictureState state = m_host.pictureState(path);
        if (state == Host::PictureState::Waiting) wanted = m_backdrop;
        if (state == Host::PictureState::Missing) wanted.clear();
    }
    if (wanted != m_backdrop) { m_backdropOld = m_backdrop; m_backdrop = wanted; m_backdropSince = m_now; }
    const float over = m_profile.reduceMotion ? 1.0f : uiSmooth(static_cast<float>(m_now - m_backdropSince) / tok::ScreenTime);
    const auto full = [this](const std::string& file, float alpha) {
        DrawCmd c;
        c.op = file.empty() ? DrawCmd::Op::Box : DrawCmd::Op::Picture;
        c.w = m_w; c.h = m_h; c.text = file; c.color = file.empty() ? tok::Road.alpha(alpha) : Color{1.0f, 1.0f, 1.0f, alpha};
        m_list.push_back(std::move(c));
    };
    full(std::string(), 1.0f);
    if (over < 1.0f && !m_backdropOld.empty()) full(m_backdropOld, 1.0f);
    full(m_backdrop, over);
}

/** darkens from the edges: how strong it is at the left, right, top and bottom edge */
void Ui::shade(float left, float right, float top, float bottom, float all)
{
    const Color none = tok::Road.alpha(0.0f);
    if (all > 0.0f) gradient(0.0f, 0.0f, m_w, m_h, tok::Road.alpha(all), tok::Road.alpha(all), false);
    if (left > 0.0f)        // two steps: nearly even under the text, then a long way out
    {
        gradient(0.0f, 0.0f, m_w * 0.24f, m_h, tok::Road.alpha(left), tok::Road.alpha(left * 0.86f), false);
        gradient(m_w * 0.24f, 0.0f, m_w * 0.36f, m_h, tok::Road.alpha(left * 0.86f), none, false);
    }
    if (right > 0.0f)
    {
        gradient(m_w * 0.42f, 0.0f, m_w * 0.34f, m_h, none, tok::Road.alpha(right * 0.86f), false);
        gradient(m_w * 0.76f, 0.0f, m_w * 0.24f, m_h, tok::Road.alpha(right * 0.86f), tok::Road.alpha(right), false);
    }
    if (top > 0.0f) gradient(0.0f, 0.0f, m_w, 260.0f, tok::Road.alpha(top), none, true);
    if (bottom > 0.0f) gradient(0.0f, m_h - 420.0f, m_w, 420.0f, none, tok::Road.alpha(bottom), true);
}

/** the whole city inside a box; align 0 puts it at the left edge of the box, 0.5 in the middle, 1 at the right edge */
Ui::Placing Ui::wholeCity(const StreetGrid& g, float x, float y, float w, float h, float align)
{
    const float sx = w / g.width, sy = h / g.height, s = sx < sy ? sx : sy;
    return {s, x + (w - g.width * s) * align, y + (h - g.height * s) * 0.5f, -1.0e6f, -1.0e6f, 1.0e6f, 1.0e6f};
}
/** the race route large inside a box; the streets around it go on beyond the box (set the limits of the screen after this) */
Ui::Placing Ui::aroundRoute(const StreetGrid& g, float x, float y, float w, float h)
{
    if (g.route.size() < 4) return wholeCity(g, x, y, w, h, 0.5f);
    float x0 = g.route[0], x1 = x0, y0 = g.route[1], y1 = y0;
    for (std::size_t i = 2; i + 1 < g.route.size(); i += 2)
    {
        x0 = std::fmin(x0, g.route[i]); x1 = std::fmax(x1, g.route[i]);
        y0 = std::fmin(y0, g.route[i + 1]); y1 = std::fmax(y1, g.route[i + 1]);
    }
    const float s = std::fmin(std::fmin(w / std::fmax(x1 - x0, 1.0f), h / std::fmax(y1 - y0, 1.0f)), 4.0f);
    return {s, x + w * 0.5f - (x0 + x1) * 0.5f * s, y + h * 0.5f - (y0 + y1) * 0.5f * s, -1.0e6f, -1.0e6f, 1.0e6f, 1.0e6f};
}

/** main roads first; `drawn` is how much of the length of all streets is there, 0..1 */
void Ui::streets(const StreetGrid& g, const Placing& at, float drawn, float strength, bool withRoute)
{
    if (!g.valid) return;
    const float thin = uiClamp(at.scale * 1.35f, 0.62f, 1.4f);
    // one road as a line on the screen, cut at the limits; a road that leaves and comes back gives two lines
    const auto draw = [&](const std::vector<float>& from, float length, float lineWidth, Color color) {
        std::vector<float> out;
        const auto flush = [&]() { if (out.size() >= 4) lines(out, lineWidth, color); out.clear(); };
        for (std::size_t i = 2; i + 1 < from.size() && length > 0.0f; i += 2)
        {
            float ax = from[i - 2], ay = from[i - 1], dx = from[i] - ax, dy = from[i + 1] - ay;
            const float d = std::hypot(dx, dy);
            if (d > length) { dx *= length / d; dy *= length / d; }
            length -= d;
            ax = at.x + ax * at.scale; ay = at.y + ay * at.scale; dx *= at.scale; dy *= at.scale;
            float t0 = 0.0f, t1 = 1.0f;         // the part of this piece inside the limits
            const auto limit = [&t0, &t1](float p, float q) {
                if (p == 0.0f) { if (q < 0.0f) t1 = -1.0f; return; }
                const float r = q / p;
                if (p < 0.0f) t0 = std::fmax(t0, r); else t1 = std::fmin(t1, r);
            };
            limit(-dx, ax - at.left); limit(dx, at.right - ax); limit(-dy, ay - at.top); limit(dy, at.bottom - ay);
            if (t0 >= t1) { flush(); continue; }
            if (t0 > 0.0f) flush();
            if (out.empty()) { out.push_back(ax + dx * t0); out.push_back(ay + dy * t0); }
            out.push_back(ax + dx * t1); out.push_back(ay + dy * t1);
            if (t1 < 1.0f) flush();
        }
        flush();
    };
    float left = g.total * uiClamp(drawn, 0.0f, 1.0f);
    for (const StreetGrid::Road& road : g.roads)
    {
        if (left <= 0.0f) break;
        draw(road.points, left, tok::RoadWidth[road.kind] * thin, tok::Paint.alpha(tok::RoadAlpha[road.kind] * strength));
        left -= road.length;
    }
    if (withRoute && g.route.size() >= 4)
    {
        float length = 0.0f;
        for (std::size_t i = 2; i + 1 < g.route.size(); i += 2) length += std::hypot(g.route[i] - g.route[i - 2], g.route[i + 1] - g.route[i - 1]);
        draw(g.route, length * uiClamp(drawn, 0.0f, 1.0f) + 0.01f, tok::RouteWidth, tok::Paint);
        box(at.x + g.route[0] * at.scale - m_shift - 9.0f, at.y + g.route[1] * at.scale - 9.0f, 18.0f, 18.0f, tok::Go);
    }
}

void Ui::header(const std::string& title, bool withProfile)
{
    text(Font::Title, tok::SizeTitle, tok::MarginX, 126.0f, title, tok::Paint, m_w * 0.6f);
    if (!withProfile) return;
    float right = m_w - tok::MarginX;
    const bool cloud = m_account.signedIn;
    const std::string money = tr("{0} Cr", number(cloud ? m_account.credits : m_profile.credits));
    textRight(Font::SemiBold, tok::SizeBody, right, 96.0f, money, tok::Sodium);
    right -= width(Font::SemiBold, tok::SizeBody, money) + tok::S3;
    const std::string level = tr("Level {0}", std::to_string(levelOf(cloud ? m_account.xp : m_profile.xp)));
    textRight(Font::Regular, tok::SizeBody, right, 96.0f, level, tok::Dust);
    right -= width(Font::Regular, tok::SizeBody, level) + tok::S3;
    textRight(Font::Medium, tok::SizeBody, right, 96.0f, fit(Font::Medium, tok::SizeBody, cloud ? m_account.name : m_profile.name, 320.0f), tok::Paint);
}

void Ui::prompts()
{
    static const char* const keyboard[] = {"Up", "Down", "Left", "Right", "Enter", "Esc", "Q", "E", "F", "Esc"};
    static const char* const gamepad[] = {"Up", "Down", "Left", "Right", "A", "B", "LB", "RB", "X", "Menu"};
    float x = tok::MarginX;
    const float baseline = m_h - 40.0f;
    for (const Prompt& p : m_prompts)
    {
        const int k = static_cast<int>(p.key);
        if (k > static_cast<int>(Key::Menu)) continue;
        const char* const* names = m_device == Device::Gamepad ? gamepad : keyboard;
        std::string label = names[k];
        if (p.key == Key::Next) label = std::string(names[static_cast<int>(Key::Previous)]) + " " + names[k];
        const float start = x, cap = width(Font::SemiBold, tok::SizeSmall, label) + 18.0f;
        // a key: a thin square outline
        lines({x, baseline - 23.0f, x + cap, baseline - 23.0f, x + cap, baseline + 7.0f, x, baseline + 7.0f, x, baseline - 23.0f}, 1.5f, tok::Paint.alpha(0.5f));
        text(Font::SemiBold, tok::SizeSmall, x + 9.0f, baseline - 2.0f, label, tok::Paint);
        x += cap + 12.0f;
        x += text(Font::Regular, tok::SizeBody, x, baseline, p.text, tok::Dust) + tok::S4;
        m_nextHits.push_back({p.text, start, baseline - 28.0f, x - start - tok::S4, 40.0f, PromptRow, k, false});
    }
}

float Ui::ease(const char* id, float target, float seconds)
{
    const auto found = m_eased.find(id);
    if (found == m_eased.end() || m_profile.reduceMotion) { m_eased[id] = target; return target; }
    float& v = found->second;
    v += (target - v) * (1.0f - std::exp(-m_delta * 4.0f / seconds));
    if (std::fabs(target - v) < 0.2f) v = target;
    return v;
}

// ---------------------------------------------------------------------------------------------------- entries

void Ui::moveRows(int count)
{
    if (count <= 0) { m_view.row = 0; return; }
    if (m_view.row >= count) m_view.row = count - 1;
    if (m_view.row < 0) m_view.row = 0;
    if (pressed(Key::Up)) { m_view.row = (m_view.row + count - 1) % count; m_used = true; }
    else if (pressed(Key::Down)) { m_view.row = (m_view.row + 1) % count; m_used = true; }
}

bool Ui::area(const std::string& label, float x, float y, float w, float h, int row, int part)
{
    m_nextHits.push_back({label, x, y, w, h, row, part, focusedRow(row)});
    return m_clickRow == row && m_clickPart == part;
}
void Ui::focusBar(float x, float top, float h) { box(x - tok::FocusGap, ease("bar", top, tok::FocusTime), tok::FocusBar, h, tok::Signal); }

bool Ui::entry(int row, float x, float baseline, const std::string& label, bool enabled, const std::string& note)
{
    const bool focused = focusedRow(row);
    const Color color = focused ? (enabled ? tok::Paint : tok::Dust) : tok::Paint.alpha(enabled ? 0.62f : 0.32f);
    const float w = text(Font::Name, tok::SizeMenu, x, baseline, label, color);
    if (focused) focusBar(x, baseline - 29.0f, 36.0f);
    if (!note.empty()) text(Font::Regular, tok::SizeSmall, x + w + 18.0f, baseline, note, focused ? tok::Paint.alpha(0.8f) : tok::Dust);
    const bool clicked = area(label, x - tok::FocusGap, baseline - 40.0f, (w > 340.0f ? w : 340.0f) + tok::FocusGap, tok::MenuPitch - 4.0f, row);
    const bool hit = clicked || (focused && pressed(Key::Accept));
    if (hit) m_used = true;
    return hit;
}

int Ui::option(int row, float x, float baseline, float w, const std::string& name, const std::string& value, bool enabled)
{
    const bool focused = focusedRow(row);
    text(Font::Medium, tok::SizeRow, x, baseline, name, focused ? tok::Paint : tok::Paint.alpha(enabled ? 0.72f : 0.4f), w * 0.55f);
    const float right = x + w, valueWidth = width(Font::Medium, tok::SizeRow, value), middle = baseline - 7.0f;
    text(Font::Medium, tok::SizeRow, right - 26.0f - valueWidth, baseline, value, focused && enabled ? tok::Paint : tok::Dust);
    box(x, baseline + 18.0f, w, 1.0f, tok::Line);
    area(name, x - tok::FocusGap, baseline - 34.0f, w + tok::FocusGap, tok::RowPitch - 2.0f, row);
    if (focused) focusBar(x, baseline - 24.0f, 32.0f);
    if (!enabled) return 0;
    if (focused) { chevron(right - 26.0f - valueWidth - 18.0f, middle, false, tok::Paint); chevron(right - 8.0f, middle, true, tok::Paint); }
    const bool less = area(name, right - valueWidth - 70.0f, baseline - 34.0f, 44.0f, tok::RowPitch - 2.0f, row, 1);
    const bool more = area(name, right - 26.0f - valueWidth, baseline - 34.0f, valueWidth + 40.0f, tok::RowPitch - 2.0f, row, 2);
    int step = less ? -1 : more ? 1 : 0;
    if (focused && step == 0) step = pressed(Key::Left) ? -1 : pressed(Key::Right) || pressed(Key::Accept) ? 1 : 0;
    if (step != 0) m_used = true;
    return step;
}

void Ui::field(int row, float x, float baseline, float w, const std::string& name, const std::string& id, const std::string& value, bool secret, std::function<void(const std::string&)> done)
{
    const bool focused = focusedRow(row), editing = m_edit.active && m_edit.id == id;
    std::string shown = editing ? m_edit.value : value;
    if (secret) { std::size_t letters = 0; for (const char c : shown) letters += (static_cast<unsigned char>(c) & 0xC0) != 0x80 ? 1u : 0u; shown.assign(letters > 24 ? 24 : letters, '*'); }
    while (!shown.empty() && width(Font::Medium, tok::SizeRow, shown) > w * 0.56f)       // the end of a long text, where the letters go in
    {
        const std::size_t n = letterBytes(static_cast<unsigned char>(shown[0]));
        shown.erase(0, n < shown.size() ? n : shown.size());
    }
    const bool empty = shown.empty() && !editing;
    const float shownWidth = width(Font::Medium, tok::SizeRow, empty ? tr("Empty") : shown);
    text(Font::Medium, tok::SizeRow, x, baseline, name, focused ? tok::Paint : tok::Paint.alpha(0.72f), w - shownWidth - 40.0f);
    text(Font::Medium, tok::SizeRow, x + w - shownWidth - 8.0f, baseline, empty ? tr("Empty") : shown, empty ? tok::Dust.alpha(0.6f) : focused ? tok::Paint : tok::Dust);
    if (editing && std::fmod(m_now, 1.0) < 0.6) box(x + w - 5.0f, baseline - 18.0f, 2.0f, 24.0f, tok::Paint);
    box(x, baseline + 18.0f, w, editing ? 2.0f : 1.0f, editing ? tok::Paint : tok::Line);
    if (focused) focusBar(x, baseline - 24.0f, 32.0f);
    const bool clicked = area(name, x - tok::FocusGap, baseline - 34.0f, w + tok::FocusGap, tok::RowPitch - 2.0f, row);
    if (!editing && (clicked || (focused && pressed(Key::Accept)))) { m_used = true; editField(id, value, secret, std::move(done)); }
}
void Ui::editField(const std::string& id, const std::string& value, bool secret, std::function<void(const std::string&)> done)
{
    m_edit.active = true; m_edit.id = id; m_edit.value = value; m_edit.secret = secret; m_edit.done = std::move(done);
}

void Ui::fact(float x, float baseline, float w, const std::string& name, const std::string& value, Color valueColor)
{
    text(Font::Regular, tok::SizeBody, x, baseline, name, tok::Dust);
    textRight(Font::Medium, tok::SizeBody, x + w, baseline, value, valueColor);
}

bool Ui::action(int row, float x, float y, const std::string& label, bool enabled)
{
    const bool focused = focusedRow(row);
    const float labelWidth = width(Font::SemiBold, 24.0f, label), w = labelWidth + 72.0f;
    if (enabled) box(x, y, w, tok::ActionHeight, tok::Signal);
    else lines({x + m_shift, y, x + w + m_shift, y, x + w + m_shift, y + tok::ActionHeight, x + m_shift, y + tok::ActionHeight, x + m_shift, y}, 1.5f, tok::Paint.alpha(0.35f));
    text(Font::SemiBold, 24.0f, x + 36.0f, y + 41.0f, label, enabled ? tok::Paint : tok::Dust);
    if (focused) box(x, y + tok::ActionHeight + 6.0f, w, 3.0f, tok::Paint);
    const bool hit = (area(label, x, y, w, tok::ActionHeight, row) || (focused && pressed(Key::Accept)));
    if (hit) m_used = true;
    return hit && enabled;
}

bool Ui::strip(int row, float x, float baseline, float w, const std::vector<std::string>& names, int& pick, int marked, Font font, float size)
{
    const int count = static_cast<int>(names.size());
    if (count == 0) return false;
    const int before = pick;
    pick = pick < 0 ? 0 : pick >= count ? count - 1 : pick;
    if (focusedRow(row))
    {
        if (pressed(Key::Left)) { pick = (pick + count - 1) % count; m_used = true; }
        else if (pressed(Key::Right)) { pick = (pick + 1) % count; m_used = true; }
    }
    if (m_clickRow == row && m_clickPart >= 0 && m_clickPart < count) pick = m_clickPart;
    std::vector<float> at(names.size() + 1, 0.0f);
    const float gap = 36.0f;
    for (std::size_t i = 0; i < names.size(); ++i) at[i + 1] = at[i] + width(font, size, names[i]) + gap;
    // the focused name stays inside: it is moved to a third of the way when there is more than fits
    const float total = at.back() - gap, here = at[static_cast<std::size_t>(pick)];
    const float wanted = total <= w ? 0.0f : uiClamp(here - w * 0.33f, 0.0f, total - w);
    const float scroll = ease(("strip" + std::to_string(row)).c_str(), wanted, tok::FocusTime * 1.5f);
    for (std::size_t i = 0; i < names.size(); ++i)
    {
        const float left = x + at[i] - scroll, wide = at[i + 1] - at[i] - gap;
        if (left < x - 2.0f || left + wide > x + w + 2.0f) continue;            // whole names only, nothing is cut
        const bool chosen = static_cast<int>(i) == pick;
        text(font, size, left, baseline, names[i], chosen ? tok::Paint : tok::Paint.alpha(focusedRow(row) ? 0.6f : 0.42f));
        if (chosen) box(left, baseline + 12.0f, wide, 3.0f, focusedRow(row) ? tok::Signal : tok::Paint.alpha(0.5f));
        if (static_cast<int>(i) == marked && !chosen) box(left, baseline + 13.0f, wide, 1.0f, tok::Paint.alpha(0.7f));
        area(names[i], left - 12.0f, baseline - 32.0f, wide + 24.0f, 48.0f, row, static_cast<int>(i));
    }
    return pick != before;
}

void Ui::ask(const std::string& title, const std::string& what, const std::string& yes, std::function<void()> act)
{
    m_dialog.open = true; m_dialog.title = title; m_dialog.text = what; m_dialog.yes = yes; m_dialog.action = std::move(act); m_dialog.focus = 1;
    m_eased.erase("bar");
}
void Ui::dialog()
{
    box(0.0f, 0.0f, m_w, m_h, tok::Road.alpha(0.5f));
    if (pressed(Key::Up) || pressed(Key::Down)) m_dialog.focus = 1 - m_dialog.focus;
    const float x = tok::MarginX, y = m_h * 0.40f;
    text(Font::Title, tok::SizeSection, x, y, m_dialog.title, tok::Paint, m_w - x * 2.0f);
    float line = paragraph(Font::Regular, tok::SizeBody, x, y + 44.0f, tok::TextWidth, m_dialog.text, tok::Dust) + 40.0f;
    int chosen = pressed(Key::Back) ? 1 : pressed(Key::Accept) ? m_dialog.focus : -1;
    const std::string labels[2] = {m_dialog.yes, tr("Cancel")};
    for (int i = 0; i < 2; ++i)
    {
        const bool focused = m_dialog.focus == i;
        const float w = text(Font::Name, tok::SizeMenu, x, line, labels[i], focused ? tok::Paint : tok::Paint.alpha(0.62f));
        if (focused) focusBar(x, line - 29.0f, 36.0f);
        if (area(labels[i], x - tok::FocusGap, line - 40.0f, w + 60.0f, tok::MenuPitch - 4.0f, DialogRow + i)) chosen = i;
        m_nextHits.back().focused = focused;
        line += tok::MenuPitch;
    }
    prompt(Key::Accept, tr("Choose"));
    prompt(Key::Back, tr("Cancel"));
    if (chosen < 0) return;
    m_used = true;
    m_dialog.open = false;
    m_eased.erase("bar");
    if (chosen == 0) { const std::function<void()> act = m_dialog.action; act(); }
}
} // namespace ogui
