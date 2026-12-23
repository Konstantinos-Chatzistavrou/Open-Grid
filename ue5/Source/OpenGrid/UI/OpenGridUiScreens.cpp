// Apache-2.0: what every screen shows (docs/ui_design.md). Texts are written in English here and translated with tr();
// tools/ue5/test_ui.py checks that every one of them is in the language files.
//
// Where the Unreal version cannot do something yet, the entry is left out or the screen says so (docs/ue5_ui.md lists them).
#include "OpenGridUiCore.h"

#include <cmath>

namespace ogui
{
namespace
{
constexpr const char* WeatherNames[] = {"Clear", "Some cloud", "Rain on the way", "Light rain", "Storm", "Drying road"};    // EOpenGridWeatherPreset
constexpr int LapChoices[] = {1, 3, 5, 10};
constexpr const char* Languages[][2] = {{"en", "English"}, {"de", "Deutsch"}, {"es", "Espa\xC3\xB1ol"}, {"fr", "Fran\xC3\xA7\x61is"}, {"ja", "\xE6\x97\xA5\xE6\x9C\xAC\xE8\xAA\x9E"}};
constexpr const char* Hints[] = {
    "Brake in a straight line, then turn in.",
    "Look at the exit of the corner, not at the wall.",
    "Cold tyres grip less: take the first two corners gently.",
    "A little throttle in the middle of a corner keeps the car steady.",
    "In the rain, brake earlier and turn more slowly.",
    "When the front slides, open the steering a little.",
};
const char* layoutName(const std::string& layout) { return layout == "awd" ? "Four-wheel drive" : layout == "fwd" ? "Front-wheel drive" : "Rear-wheel drive"; }
std::string decimals(double v, int digits)
{
    const long long f = digits == 1 ? 10 : 100, n = std::llround(v * static_cast<double>(f));
    std::string rest = std::to_string(n % f);
    if (digits == 2 && rest.size() < 2) rest = "0" + rest;
    return std::to_string(n / f) + "." + rest;
}
int cycled(int index, int step, int count) { return count <= 0 ? 0 : ((index + step) % count + count) % count; }
Color colorOf(const std::string& code)
{
    unsigned v = 0;
    if (code.size() != 7 || code[0] != '#') return tok::Kerb;
    for (std::size_t i = 1; i < 7; ++i)
    {
        const char c = code[i];
        v = v * 16u + static_cast<unsigned>(c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : 0);
    }
    return hex(v);
}
/** the garage's options are texts; the look wants numbers for some and yes or no for others */
Json lookValue(const std::string& key, const std::string& id)
{
    if (key == "livery" || key == "tint") return Json(id.empty() ? 0 : id[0] - '0');
    if (key == "smokedTails") return Json(id == "1");
    return Json(id);
}
std::string lookId(const Json& v) { return v.kind == Json::Kind::String ? v.text : std::to_string(v.whole()); }
} // namespace

// ---------------------------------------------------------------------------------------------------- shared

void Ui::startDrive(const std::string& cityId)
{
    m_profile.city = cityId;
    saveNow();
    m_host.drive(cityId);
}

void Ui::showCurrentCar()
{
    const CarInfo* mine = car(m_profile.car);
    if (!mine) return;
    const std::string json = look(mine->id), key = mine->id + json;
    if (key == m_shownCar) return;
    m_shownCar = key;
    m_host.showCar(*mine, json);
}

void Ui::finishedRace()
{
    Profile& p = m_profile;
    const std::string key = p.race.city + ":" + std::to_string(p.race.laps);
    const auto old = p.records.find(key);
    m_oldRecord = old == p.records.end() ? 0.0 : old->second;
    m_newRecord = m_result.seconds > 0.0 && (m_oldRecord <= 0.0 || m_result.seconds < m_oldRecord);
    if (m_newRecord) p.records[key] = m_result.seconds;
    p.xp += m_result.xp > 0 ? m_result.xp : 0;
    p.credits += m_result.credits > 0 ? m_result.credits : 0;
    Json entry = Json::object();
    entry.set("city", p.race.city); entry.set("laps", p.race.laps); entry.set("seconds", m_result.seconds); entry.set("car", p.car); entry.set("xp", m_result.xp);
    p.history.insert(p.history.begin(), entry);
    if (p.history.size() > 50) p.history.resize(50);
    saveNow();
}

// ---------------------------------------------------------------------------------------------------- home

void Ui::screenHome()
{
    showCurrentCar();
    shade(0.86f, 0.0f, 0.30f, 0.62f);
    text(Font::Wordmark, tok::SizeWordmark, tok::MarginX - 4.0f, 138.0f, "OPEN GRID", tok::Paint);
    header(std::string());

    const CityInfo* here = city(m_profile.city);
    const bool built = m_host.cityBuilt(m_profile.city);
    struct Item { std::string label, note; Screen target; };
    const Item items[] = {
        {tr("Drive in {0}", here->name), built ? tr("Free driving, no clock. Left and right change the city.") : tr("{0} is not in this version yet: you drive without the city.", here->name), Screen::None},
        {tr("Race"), tr("Laps through the streets against the clock."), Screen::Race},
        {tr("Multiplayer"), m_party.link == PartyState::Link::On ? tr("You are in a party.") : tr("Join the room of a friend."), Screen::Multiplayer},
        {tr("Garage"), tr("Colours, wheels and body parts for your car."), Screen::Garage},
        {tr("Market"), tr("All cars, with their figures and prices."), Screen::Market},
        {tr("Career"), tr("Level, records and your account."), Screen::Career},
        {tr("Settings"), tr("Picture, sound, driving help, language."), Screen::Settings},
    };
    const int count = static_cast<int>(sizeof(items) / sizeof(items[0]));
    moveRows(count);
    if (m_view.row == 0 && (pressed(Key::Left) || pressed(Key::Right)) && (m_party.link != PartyState::Link::On || m_party.leader))
    {
        int index = 0;
        for (std::size_t i = 0; i < m_cities.size(); ++i) if (m_cities[i].id == m_profile.city) index = static_cast<int>(i);
        m_profile.city = m_cities[static_cast<std::size_t>(cycled(index, pressed(Key::Left) ? -1 : 1, static_cast<int>(m_cities.size())))].id;
        m_used = true;
        saveNow();
    }
    float y = m_h - 116.0f - tok::MenuPitch * static_cast<float>(count - 1) - 30.0f;
    for (int i = 0; i < count; ++i)
    {
        const Item& item = items[i];
        const bool focused = focusedRow(i);
        const float at = ease(("home" + std::to_string(i)).c_str(), y, tok::FocusTime);
        const bool chosen = entry(i, tok::MarginX, at, item.label);
        if (focused)
        {
            text(Font::Regular, tok::SizeBody, tok::MarginX, y + 30.0f, item.note, tok::Dust);
            if (i == 0) { const float end = tok::MarginX + width(Font::Name, tok::SizeMenu, item.label) + 34.0f; chevron(end, at - 12.0f, false, tok::Paint); chevron(end + 24.0f, at - 12.0f, true, tok::Paint); }
        }
        if (chosen && i == 0) startDrive(m_profile.city);
        else if (chosen) { push(item.target); return; }
        y += tok::MenuPitch + (focused ? 30.0f : 0.0f);
    }
    if (const CarInfo* mine = car(m_profile.car))
    {
        textRight(Font::Name, tok::SizeSection, m_w - tok::MarginX, m_h - 146.0f, mine->name, tok::Paint);
        textRight(Font::Regular, tok::SizeBody, m_w - tok::MarginX, m_h - 112.0f, tr("{0} hp, {1} kg", number(mine->hp), number(mine->kg)), tok::Dust);
    }
    if (pressed(Key::Back)) { m_used = true; ask(tr("Leave the game?"), tr("Your garage, records and settings are saved."), tr("Leave the game"), [this]() { m_host.quit(); }); }
    prompt(Key::Accept, tr("Choose"));
    prompt(Key::Back, tr("Leave the game"));
}

// ---------------------------------------------------------------------------------------------------- cities

void Ui::screenCities()
{
    const int count = static_cast<int>(m_cities.size());
    if (m_view.row >= count) m_view.row = m_view.column;            // the mouse is on the button: the city stays
    moveRows(count);
    m_view.column = m_view.row;
    const CityInfo& now = m_cities[static_cast<std::size_t>(m_view.row)];
    const StreetGrid& map = grid(now.id);
    const bool built = m_host.cityBuilt(now.id), mayChoose = m_party.link != PartyState::Link::On || m_party.leader;
    if (m_gridCity != now.id) { m_gridCity = now.id; m_gridStart = m_now; }
    const float drawn = m_profile.reduceMotion ? 1.0f : static_cast<float>(m_now - m_gridStart) / tok::GridTime;

    backdrop("Cities/" + now.id + ".png");
    const bool photo = !m_backdrop.empty();
    shade(photo ? 0.92f : 0.0f, photo ? 0.90f : 0.0f, 0.4f, 0.75f);
    header(tr("Cities"));

    const float top = 214.0f, bottom = m_h - 104.0f, pitch = 54.0f;
    const int fits = static_cast<int>((bottom - top) / pitch);
    const float last = static_cast<float>(count > fits ? count - fits : 0), wanted = static_cast<float>(m_view.row) - static_cast<float>(fits) * 0.5f + 0.5f;
    const float scroll = ease("cities", (wanted < 0.0f ? 0.0f : wanted > last ? last : std::floor(wanted)) * pitch, tok::FocusTime * 1.5f);
    for (int i = 0; i < count; ++i)
    {
        const CityInfo& c = m_cities[static_cast<std::size_t>(i)];
        const float y = top + static_cast<float>(i) * pitch - scroll;
        if (y < top - 4.0f || y > bottom - 14.0f) continue;
        if (entry(i, tok::MarginX, y, c.name, m_host.cityBuilt(c.id), c.id == m_profile.city && m_inGame ? tr("You are here") : std::string()) && mayChoose) { startDrive(c.id); return; }
    }
    // a thin bar at the left edge of the list says where in the list this is
    if (count > fits)
    {
        const float h = bottom - top;
        box(52.0f, top - 28.0f, 2.0f, h, tok::Line);
        box(52.0f, top - 28.0f + h * scroll / (static_cast<float>(count) * pitch), 2.0f, h * static_cast<float>(fits) / static_cast<float>(count), tok::Paint.alpha(0.6f));
    }

    const float wide = 560.0f, x = m_w - tok::MarginX - wide;
    const float base = m_h - 104.0f - tok::ActionHeight;            // top of the button
    const float gridTop = 156.0f, gridHeight = base - 262.0f - gridTop;
    // without a picture the streets are the picture: they take the space between the list and the facts
    if (photo) streets(map, wholeCity(map, x, gridTop, wide, gridHeight, 0.0f), drawn, 1.0f, false);
    else streets(map, wholeCity(map, 520.0f, 176.0f, x - 104.0f - 520.0f, m_h - 104.0f - 176.0f, 0.5f), drawn, 1.0f, false);
    float y = base - 208.0f;
    text(Font::Name, 28.0f, x, y, now.district, tok::Paint, wide);
    y = paragraph(Font::Regular, tok::SizeBody, x, y + 36.0f, wide, now.blurb, tok::Paint.alpha(0.86f)) + 8.0f;
    const std::string side = now.leftHand ? tr("You drive on the left.") : tr("You drive on the right.");
    text(Font::Regular, tok::SizeBody, x, y, map.km > 0.0 ? tr("{0} km of streets.", number(std::llround(map.km))) + " " + side : side, tok::Dust);
    if (!built) text(Font::Medium, tok::SizeBody, x, base - 24.0f, tr("This city has not been added to this version yet."), tok::Sodium);
    else if (!mayChoose) text(Font::Medium, tok::SizeBody, x, base - 24.0f, tr("The leader of the party chooses the city."), tok::Sodium);
    if (action(count, x, base, built ? tr("Drive here") : tr("Drive without the city"), mayChoose)) { startDrive(now.id); return; }

    if (pressed(Key::Back)) { m_used = true; back(); return; }
    prompt(Key::Accept, built ? tr("Drive here") : tr("Drive without the city"));
    prompt(Key::Back, tr("Back"));
}

// ---------------------------------------------------------------------------------------------------- race

void Ui::screenRace()
{
    const CityInfo& here = *city(m_profile.city);
    const StreetGrid& map = grid(here.id);
    const bool ready = m_host.cityBuilt(here.id) && here.routeKm > 0.0;
    if (m_gridCity != here.id) { m_gridCity = here.id; m_gridStart = m_now; }
    const float drawn = m_profile.reduceMotion ? 1.0f : static_cast<float>(m_now - m_gridStart) / tok::GridTime;
    backdrop("Cities/" + here.id + ".png");
    if (!m_backdrop.empty()) { DrawCmd veil; veil.w = m_w; veil.h = m_h; veil.color = tok::Road.alpha(0.80f); m_list.push_back(veil); }
    const float mapLeft = 820.0f;
    Placing at = aroundRoute(map, mapLeft + 90.0f, 210.0f, m_w - tok::MarginX - mapLeft - 90.0f, m_h - 210.0f - 250.0f);
    at.left = mapLeft - 60.0f; at.top = 0.0f; at.right = m_w; at.bottom = m_h;
    streets(map, at, drawn, 0.42f, false);
    gradient(at.left - 2.0f, 0.0f, 260.0f, m_h, tok::Road, tok::Road.alpha(0.0f), false);
    shade(0.0f, 0.0f, 0.85f, 0.9f);
    box(at.left - 2.0f, 0.0f, m_w - at.left + 2.0f, 130.0f, tok::Road);        // no streets behind the name and the credits
    gradient(at.left - 2.0f, 130.0f, m_w - at.left + 2.0f, 90.0f, tok::Road, tok::Road.alpha(0.0f), true);
    streets(map, at, drawn, 0.0f, true);       // the route on top of the darkening
    header(tr("Race"));
    moveRows(4);

    const float x = tok::MarginX, w = 620.0f;
    float y = 230.0f;
    RaceSetup& r = m_profile.race;
    if (const int step = option(0, x, y, w, tr("City"), here.name))
    {
        int index = 0;
        for (std::size_t i = 0; i < m_cities.size(); ++i) if (m_cities[i].id == here.id) index = static_cast<int>(i);
        m_profile.city = m_cities[static_cast<std::size_t>(cycled(index, step, static_cast<int>(m_cities.size())))].id;
        saveNow();
    }
    y += tok::RowPitch;
    if (const int step = option(1, x, y, w, tr("Laps"), std::to_string(r.laps)))
    {
        int index = 1;
        for (int i = 0; i < 4; ++i) if (LapChoices[i] == r.laps) index = i;
        r.laps = LapChoices[cycled(index, step, 4)];
        saveNow();
    }
    y += tok::RowPitch;
    if (const int step = option(2, x, y, w, tr("Weather"), tr(WeatherNames[r.weather]))) { r.weather = cycled(r.weather, step, 6); saveNow(); }
    y += tok::RowPitch + 14.0f;
    if (here.routeKm > 0.0) { fact(x, y, w, tr("Distance"), tr("{0} km", decimals(here.routeKm * r.laps, 1)), tok::Paint); y += 36.0f; }
    const auto best = m_profile.records.find(here.id + ":" + std::to_string(r.laps));
    fact(x, y, w, tr("Your best time"), best == m_profile.records.end() ? tr("None yet") : clock(best->second), best == m_profile.records.end() ? tok::Dust : tok::Sodium);
    y += 52.0f;
    paragraph(Font::Regular, tok::SizeBody, x, y, tok::TextWidth, tr("You race against the clock: other drivers and police cars do not drive in this version yet. Rain changes the grip, but you do not see it fall."), tok::Dust);

    const float base = m_h - 104.0f - tok::ActionHeight;
    if (!ready) paragraph(Font::Medium, tok::SizeBody, x, base - 52.0f, tok::TextWidth, tr("A race needs the streets of {0}, and they are not in this version yet.", here.name), tok::Sodium);
    if (action(3, x, base, tr("Start race"), ready))
    {
        r.city = here.id;
        saveNow();
        m_host.race(r);
        return;
    }
    textRight(Font::Name, 28.0f, m_w - tok::MarginX, m_h - 104.0f - 28.0f, here.route, tok::Paint);
    if (here.routeKm > 0.0) textRight(Font::Regular, tok::SizeBody, m_w - tok::MarginX, m_h - 104.0f + 4.0f, tr("{0} km a lap", decimals(here.routeKm, 1)), tok::Dust);
    if (pressed(Key::Back)) { m_used = true; back(); return; }
    prompt(Key::Accept, m_view.row == 3 ? tr("Start race") : tr("Change"));
    prompt(Key::Back, tr("Back"));
}

// ---------------------------------------------------------------------------------------------------- garage

void Ui::screenGarage()
{
    const CarInfo& mine = *car(m_profile.car);
    shade(0.30f, 0.86f, 0.45f, 0.97f);
    header(tr("Garage"));

    // only what this car can really show: a part has to be in the build
    struct Shown { const GarageGroup* group; std::vector<const GarageOption*> options; };
    const auto shownGroups = [&](const GarageTab& tab) {
        std::vector<Shown> out;
        for (const GarageGroup& g : tab.groups)
        {
            Shown s{&g, {}};
            for (const GarageOption& o : g.options) if (g.kind != "part" || o.id == "stock" || o.id == "same" || o.id == "none" || m_host.partBuilt(mine.id, g.key, o.id)) s.options.push_back(&o);
            if (s.options.size() > 1) out.push_back(std::move(s));
        }
        return out;
    };
    std::vector<std::string> tabNames{tr("Car")};
    std::vector<int> tabIndex{-1};
    for (std::size_t i = 0; i < m_garage.size(); ++i) if (!shownGroups(m_garage[i]).empty()) { tabNames.push_back(tr(m_garage[i].name)); tabIndex.push_back(static_cast<int>(i)); }
    const int tabs = static_cast<int>(tabNames.size());
    if (m_garageTab >= tabs) m_garageTab = 0;
    const int tabBefore = m_garageTab;
    if (pressed(Key::Previous) || pressed(Key::Next)) { m_garageTab = cycled(m_garageTab, pressed(Key::Previous) ? -1 : 1, tabs); m_used = true; }

    const float lineY = m_h - 132.0f;
    strip(100, tok::MarginX, lineY, m_w - tok::MarginX * 2.0f, tabNames, m_garageTab, -1, Font::Medium, 24.0f);
    if (m_garageTab != tabBefore) { m_garagePick.clear(); m_view.row = 0; }
    box(0.0f, lineY - 48.0f, m_w, 1.0f, tok::Line);

    Json fitted = Json::parse(look(mine.id));
    Json preview = fitted;
    bool changed = false;
    std::string focusName;
    if (tabIndex[static_cast<std::size_t>(m_garageTab)] < 0)
    {
        std::vector<std::string> names, ids;
        for (const CarInfo& c : m_cars) if (owns(c)) { names.push_back(c.name); ids.push_back(c.id); }
        int pick = 0;
        for (std::size_t i = 0; i < ids.size(); ++i) if (ids[i] == m_profile.car) pick = static_cast<int>(i);
        if (m_view.row != 100) m_view.row = 0;
        text(Font::Regular, tok::SizeBody, tok::MarginX, lineY - 84.0f, tr("Your cars"), tok::Dust);
        if (strip(0, tok::MarginX + 200.0f, lineY - 84.0f, m_w - tok::MarginX * 2.0f - 200.0f, names, pick)) { m_profile.car = ids[static_cast<std::size_t>(pick)]; saveNow(); }
        if (pressed(Key::Up) || pressed(Key::Down)) m_used = true;
        if (const CarInfo* now = car(m_profile.car)) if (!m_host.carBuilt(now->id)) text(Font::Medium, tok::SizeBody, tok::MarginX, 176.0f, tr("The body of this car is not in this version yet. It drives with its own figures and a plain shape."), tok::Sodium);
        showCurrentCar();
    }
    else
    {
        const std::vector<Shown> groups = shownGroups(m_garage[static_cast<std::size_t>(tabIndex[static_cast<std::size_t>(m_garageTab)])]);
        const int count = static_cast<int>(groups.size());
        if (m_view.row == 100 && (pressed(Key::Up) || pressed(Key::Down))) { m_view.row = pressed(Key::Up) ? count - 1 : 0; m_used = true; }
        if (m_view.row != 100) moveRows(count);
        // at most three rows at a time, so that the car stays free
        const int visible = count < 3 ? count : 3;
        const int row = m_view.row == 100 ? 0 : m_view.row, first = row < visible ? 0 : row - visible + 1;
        for (int i = first; i < first + visible; ++i)
        {
            const Shown& s = groups[static_cast<std::size_t>(i)];
            const float y = lineY - 84.0f - 66.0f * static_cast<float>(first + visible - 1 - i);
            const bool focused = focusedRow(i);
            text(Font::Regular, tok::SizeBody, tok::MarginX, y, tr(s.group->name), focused ? tok::Paint : tok::Dust, 190.0f);
            const std::string current = lookId(fitted[s.group->key]);
            int marked = -1;
            for (std::size_t o = 0; o < s.options.size(); ++o) if (s.options[o]->id == current) marked = static_cast<int>(o);
            if (m_garagePick.find(s.group->key) == m_garagePick.end()) m_garagePick[s.group->key] = marked < 0 ? 0 : marked;
            int& pick = m_garagePick[s.group->key];
            if (!focused && m_clickRow != i) pick = marked < 0 ? 0 : marked;        // leaving a row puts back what is fitted
            const float left = tok::MarginX + 200.0f, wide = m_w - tok::MarginX * 2.0f - 200.0f;
            if (s.group->kind == "colour")
            {
                const int n = static_cast<int>(s.options.size());
                if (focused && (pressed(Key::Left) || pressed(Key::Right))) { pick = cycled(pick, pressed(Key::Left) ? -1 : 1, n); m_used = true; }
                for (int o = 0; o < n; ++o)
                {
                    const float sx = left + static_cast<float>(o) * 72.0f, sy = y - 26.0f;
                    const std::string& code = s.options[static_cast<std::size_t>(o)]->id;
                    if (code.empty()) { box(sx, sy, 56.0f, 34.0f, tok::Kerb); lines({sx + 8.0f + m_shift, sy + 28.0f, sx + 48.0f + m_shift, sy + 6.0f}, 2.0f, tok::Dust); }
                    else { box(sx - 1.0f, sy - 1.0f, 58.0f, 36.0f, tok::Line); box(sx, sy, 56.0f, 34.0f, colorOf(code)); }
                    if (o == pick) box(sx, sy + 40.0f, 56.0f, 3.0f, focused ? tok::Signal : tok::Paint.alpha(0.5f));
                    else if (o == marked) box(sx, sy + 41.0f, 56.0f, 1.0f, tok::Paint.alpha(0.7f));
                    if (area(tr(s.group->name) + " " + code, sx - 8.0f, sy - 8.0f, 72.0f, 58.0f, i, o)) pick = o;
                }
            }
            else
            {
                std::vector<std::string> names;
                for (const GarageOption* o : s.options) names.push_back(tr(o->name));
                strip(i, left, y, wide, names, pick, marked, Font::Medium, tok::SizeRow);
            }
            if (!focused || pick < 0 || pick >= static_cast<int>(s.options.size())) continue;
            const GarageOption& chosen = *s.options[static_cast<std::size_t>(pick)];
            focusName = tr(chosen.name);
            changed = s.group->kind == "look" || pick != marked;
            if (s.group->kind == "look") for (std::size_t k = 0; k < chosen.set.keys.size(); ++k) preview.set(chosen.set.keys[k], chosen.set.items[k]);
            else preview.set(s.group->key, lookValue(s.group->key, chosen.id));
        }
        const std::string json = preview.print(), key = mine.id + json;
        if (key != m_shownCar) { m_shownCar = key; m_host.showCar(mine, json); }
        if (changed && (pressed(Key::Accept) || m_clickRow >= 0) && m_clickRow != 100)
        {
            m_profile.looks[mine.id] = preview;
            m_garagePick.clear();
            m_used = true;
            saveNow();
            toast(tr("Fitted"), false);
        }
    }

    const CarInfo& now = *car(m_profile.car);
    const float x = m_w - tok::MarginX - 380.0f;
    float y = 260.0f;
    text(Font::Name, tok::SizeMenu, x, y, now.name, tok::Paint, 380.0f);
    y += 32.0f;
    y = paragraph(Font::Regular, tok::SizeSmall, x, y, 380.0f, now.engine.empty() ? tr(layoutName(now.layout)) : now.engine + ", " + tr(layoutName(now.layout)), tok::Dust) + 22.0f;
    fact(x, y, 380.0f, tr("Power"), tr("{0} hp", number(now.hp)), tok::Paint); y += 36.0f;
    fact(x, y, 380.0f, tr("Weight"), tr("{0} kg", number(now.kg)), tok::Paint); y += 36.0f;
    fact(x, y, 380.0f, tr("Grip"), decimals(now.grip, 2) + " g", tok::Paint); y += 36.0f;
    fact(x, y, 380.0f, tr("Top speed"), tr("{0} km/h", number(now.vmax)), tok::Paint); y += 44.0f;
    paragraph(Font::Regular, tok::SizeSmall, x, y, 380.0f, tr("Parts change how the car looks. In this version they do not change how it drives."), tok::Dust);

    if (pressed(Key::Back))
    {
        m_used = true;
        m_shownCar.clear();
        back();
        showCurrentCar();
        return;
    }
    if (changed) prompt(Key::Accept, focusName.empty() ? tr("Use this") : tr("Fit {0}", focusName));
    prompt(Key::Next, tr("Category"));
    prompt(Key::Back, tr("Back"));
}

// ---------------------------------------------------------------------------------------------------- market

void Ui::screenMarket()
{
    const int count = static_cast<int>(m_cars.size());
    std::vector<std::string> names;
    int inUse = -1;
    for (int i = 0; i < count; ++i) { names.push_back(m_cars[static_cast<std::size_t>(i)].name); if (m_cars[static_cast<std::size_t>(i)].id == m_profile.car) inUse = i; }
    m_view.row = 0;
    shade(0.72f, 0.78f, 0.45f, 0.97f);
    header(tr("Market"));
    const float lineY = m_h - 132.0f;
    box(0.0f, lineY - 48.0f, m_w, 1.0f, tok::Line);
    strip(0, tok::MarginX, lineY, m_w - tok::MarginX * 2.0f, names, m_marketCar, inUse, Font::Medium, 24.0f);
    const CarInfo& now = m_cars[static_cast<std::size_t>(m_marketCar)];
    const std::string json = look(now.id), key = now.id + json;
    if (key != m_shownCar) { m_shownCar = key; m_host.showCar(now, json); }

    const float x = tok::MarginX, base = lineY - 88.0f - tok::ActionHeight;
    float y = base - 176.0f;
    text(Font::Title, tok::SizeTitle, x, y, now.name, tok::Paint, m_w * 0.55f);
    paragraph(Font::Regular, tok::SizeBody, x, y + 42.0f, tok::TextWidth, now.tag, tok::Dust);
    if (!m_host.carBuilt(now.id)) text(Font::Medium, tok::SizeBody, x, y - 88.0f, tr("The body of this car is not in this version yet. It drives with its own figures and a plain shape."), tok::Sodium);

    const float right = m_w - tok::MarginX - 420.0f;
    float line = base + 42.0f - 36.0f * 7.0f;
    fact(right, line, 420.0f, tr("Maker"), now.brand, tok::Paint); line += 36.0f;
    fact(right, line, 420.0f, tr("Drive"), tr(layoutName(now.layout)), tok::Paint); line += 36.0f;
    fact(right, line, 420.0f, tr("Power"), tr("{0} hp", number(now.hp)), tok::Paint); line += 36.0f;
    fact(right, line, 420.0f, tr("Weight"), tr("{0} kg", number(now.kg)), tok::Paint); line += 36.0f;
    fact(right, line, 420.0f, tr("Grip"), decimals(now.grip, 2) + " g", tok::Paint); line += 36.0f;
    fact(right, line, 420.0f, tr("0 to 100 km/h"), tr("{0} s", decimals(now.accel, 1)), tok::Paint); line += 36.0f;
    fact(right, line, 420.0f, tr("Top speed"), tr("{0} km/h", number(now.vmax)), tok::Paint);

    const bool mine = owns(now), using_ = now.id == m_profile.car, afford = m_profile.credits >= now.price;
    const std::string label = using_ ? tr("You drive this car") : mine ? tr("Drive this car") : tr("Buy for {0} Cr", number(now.price));
    const bool pressedButton = action(1, x, base, label, !using_ && (mine || afford));
    const float beside = x + width(Font::SemiBold, 24.0f, label) + 72.0f + tok::S3;
    if (mine && !using_) text(Font::Regular, tok::SizeBody, beside, base + 40.0f, tr("In your garage."), tok::Go);
    else if (!mine) text(Font::Regular, tok::SizeBody, beside, base + 40.0f, afford ? tr("Or free at level {0}.", std::to_string(now.level)) : tr("You need {0} Cr more, or level {1}.", number(now.price - m_profile.credits), std::to_string(now.level)), afford ? tok::Dust : tok::Sodium);
    if (pressedButton || (pressed(Key::Accept) && !using_ && (mine || afford)))
    {
        m_used = true;
        if (mine) { m_profile.car = now.id; saveNow(); }
        else
        {
            const std::string id = now.id;
            const int price = now.price;
            ask(tr("Buy the {0}?", now.name), tr("It costs {0} Cr. You keep {1} Cr.", number(price), number(m_profile.credits - price)), tr("Buy"), [this, id, price]() {
                if (m_profile.credits < price) return;
                m_profile.credits -= price;
                m_profile.bought.push_back(id);
                m_profile.car = id;
                saveNow();
                toast(tr("It is in your garage."), false);
            });
        }
    }
    if (pressed(Key::Back)) { m_used = true; m_shownCar.clear(); back(); showCurrentCar(); return; }
    prompt(Key::Accept, mine ? tr("Drive this car") : tr("Buy"));
    prompt(Key::Right, tr("Next car"));
    prompt(Key::Back, tr("Back"));
}

// ---------------------------------------------------------------------------------------------------- multiplayer

void Ui::screenMultiplayer()
{
    using Link = PartyState::Link;
    showCurrentCar();
    shade(0.90f, 0.45f, 0.4f, 0.5f, 0.45f);
    header(tr("Multiplayer"));
    const float x = tok::MarginX, w = 620.0f, base = m_h - 104.0f - tok::ActionHeight;
    Profile& p = m_profile;
    if (m_party.link == Link::On)
    {
        moveRows(2);
        float y = 236.0f;
        text(Font::Regular, tok::SizeBody, x, y, tr("In the party"), tok::Dust);
        y += 52.0f;
        for (const PartyMember& m : m_party.members)
        {
            if (y > base - 40.0f) break;
            text(Font::Name, 28.0f, x, y, m.name, m.you ? tok::Paint : tok::Paint.alpha(0.8f), 330.0f);
            textRight(Font::Regular, tok::SizeBody, x + w, y, m.leader ? tr("Leader") : m.ready ? tr("Ready") : car(m.car) ? car(m.car)->name : std::string(), m.ready ? tok::Go : tok::Dust);
            box(x, y + 18.0f, w, 1.0f, tok::Line);
            y += tok::RowPitch;
        }
        const float right = m_w - tok::MarginX - 480.0f;
        const CityInfo* there = city(m_party.city.empty() ? p.city : m_party.city);
        text(Font::Regular, tok::SizeBody, right, 236.0f, tr("City"), tok::Dust);
        text(Font::Title, tok::SizeSection, right, 288.0f, there ? there->name : std::string(), tok::Paint, 480.0f);
        paragraph(Font::Regular, tok::SizeBody, right, 340.0f, 480.0f, tr("You see who is here and which city is chosen. The other cars do not appear on the road in this version yet."), tok::Dust);
        if (action(0, x, base, m_party.leader ? tr("Choose the city") : tr("Drive to the party"), true))
        {
            if (m_party.leader) { push(Screen::Cities); return; }
            startDrive(there ? there->id : p.city);
            return;
        }
        if (entry(1, x + 420.0f, base + 43.0f, tr("Leave the party"))) m_host.leaveParty();
    }
    else
    {
        moveRows(4);
        float y = 236.0f;
        field(0, x, y, w, tr("Your name"), "name", p.name, false, [this](const std::string& v) { if (!v.empty()) m_profile.name = v.substr(0, 24); saveNow(); }); y += tok::RowPitch;
        field(1, x, y, w, tr("Address of the room"), "address", p.partyAddress, false, [this](const std::string& v) { m_profile.partyAddress = v; saveNow(); }); y += tok::RowPitch;
        field(2, x, y, w, tr("Password"), "roompass", p.partyPassword, true, [this](const std::string& v) { m_profile.partyPassword = v; }); y += tok::RowPitch + 14.0f;
        y = paragraph(Font::Regular, tok::SizeBody, x, y, tok::TextWidth, tr("The friend who opens the room gives you its address and, if there is one, its password."), tok::Dust) + 16.0f;
        paragraph(Font::Regular, tok::SizeBody, x, y, tok::TextWidth, tr("Official races, parties with a code, the friends list and hot laps are in the browser game. They are not in this version yet."), tok::Dust);
        if (m_party.link == Link::Lost) text(Font::Medium, tok::SizeBody, x, base - 28.0f, m_party.note.empty() ? tr("The room does not answer. Check the address.") : tr(m_party.note), tok::Sodium);
        const bool busy = m_party.link == Link::Connecting;
        if (action(3, x, base, busy ? tr("Connecting") : tr("Join the room"), !busy && !p.partyAddress.empty())) m_host.connectParty(p.partyAddress, p.name, p.partyPassword);
    }
    if (pressed(Key::Back)) { m_used = true; back(); return; }
    prompt(Key::Accept, m_edit.active ? tr("Done") : tr("Choose"));
    prompt(Key::Back, m_edit.active ? tr("Cancel") : tr("Back"));
}

// ---------------------------------------------------------------------------------------------------- career

void Ui::screenCareer()
{
    showCurrentCar();
    shade(0.90f, 0.45f, 0.5f, 0.5f, 0.62f);
    header(tr("Career"));
    const std::vector<std::string> pages{tr("Progress"), tr("Races"), tr("Account")};
    if (pressed(Key::Previous) || pressed(Key::Next)) { m_careerPage = cycled(m_careerPage, pressed(Key::Previous) ? -1 : 1, 3); m_view.row = 0; m_used = true; }
    const bool in = m_account.signedIn;
    moveRows(m_careerPage == 2 ? (in ? 2 : 7) : 1);
    const float x = tok::MarginX;
    if (strip(0, x, 212.0f, 800.0f, pages, m_careerPage)) m_view.row = 0;
    const Profile& p = m_profile;
    if (m_careerPage == 0)
    {
        float done = 0.0f;
        const int missing = xpMissing(p.xp, done), level = levelOf(p.xp);
        text(Font::Title, tok::SizePlace, x - 8.0f, 440.0f, std::to_string(level), tok::Paint);
        const float beside = x + width(Font::Title, tok::SizePlace, std::to_string(level)) + tok::S4;
        text(Font::Name, tok::SizeMenu, beside, 372.0f, tr("Level"), tok::Paint);
        text(Font::Regular, tok::SizeBody, beside, 408.0f, missing > 0 ? tr("{0} XP to level {1}", number(missing), std::to_string(level + 1)) : tr("The highest level"), tok::Dust);
        box(beside, 430.0f, 480.0f, 4.0f, tok::Line);
        box(beside, 430.0f, 480.0f * done, 4.0f, tok::Sodium);
        int cars = 0;
        for (const CarInfo& c : m_cars) cars += owns(c) ? 1 : 0;
        float y = 530.0f;
        fact(x, y, 620.0f, tr("Credits"), tr("{0} Cr", number(p.credits)), tok::Sodium); y += 40.0f;
        fact(x, y, 620.0f, tr("Cars in the garage"), tr("{0} of {1}", std::to_string(cars), std::to_string(m_cars.size())), tok::Paint); y += 40.0f;
        fact(x, y, 620.0f, tr("Races finished"), number(static_cast<long long>(p.history.size())) + (p.history.size() >= 50 ? "+" : ""), tok::Paint); y += 40.0f;
        fact(x, y, 620.0f, tr("Records"), number(static_cast<long long>(p.records.size())), tok::Paint); y += 60.0f;
        for (const CarInfo& c : m_cars) if (c.level == level + 1) { text(Font::Regular, tok::SizeBody, x, y, tr("At level {0} you get the {1}.", std::to_string(level + 1), c.name), tok::Paint); break; }
    }
    else if (m_careerPage == 1)
    {
        float y = 280.0f;
        if (p.history.empty()) paragraph(Font::Regular, tok::SizeBody, x, y, tok::TextWidth, tr("You have not finished a race yet. Your races and best times will be here."), tok::Dust);
        for (const Json& h : p.history)
        {
            if (y > m_h - 130.0f) break;
            const std::string id = h["city"].str();
            const int laps = h["laps"].whole(1);
            const CityInfo* where = city(id);
            const CarInfo* with = car(h["car"].str());
            const auto best = p.records.find(id + ":" + std::to_string(laps));
            const bool record = best != p.records.end() && std::fabs(best->second - h["seconds"].num()) < 0.0005;
            text(Font::Medium, tok::SizeRow, x, y, where ? where->name : id, tok::Paint, 300.0f);
            text(Font::Regular, tok::SizeBody, x + 320.0f, y, laps == 1 ? tr("1 lap") : tr("{0} laps", std::to_string(laps)), tok::Dust);
            text(Font::Regular, tok::SizeBody, x + 450.0f, y, with ? with->name : std::string(), tok::Dust, 300.0f);
            textRight(Font::Medium, tok::SizeRow, x + 900.0f, y, clock(h["seconds"].num()), record ? tok::Sodium : tok::Paint);
            if (record) text(Font::Regular, tok::SizeSmall, x + 924.0f, y, tr("Best time"), tok::Sodium);
            box(x, y + 18.0f, 900.0f, 1.0f, tok::Line);
            y += tok::RowPitch;
        }
    }
    else if (in)
    {
        float y = 290.0f;
        text(Font::Title, tok::SizeSection, x, y, m_account.name, tok::Paint, 620.0f); y += 56.0f;
        fact(x, y, 620.0f, tr("Level"), std::to_string(levelOf(m_account.xp)), tok::Paint); y += 40.0f;
        fact(x, y, 620.0f, tr("Credits"), tr("{0} Cr", number(m_account.credits)), tok::Sodium); y += 40.0f;
        fact(x, y, 620.0f, tr("Licence"), m_account.licence, tok::Paint); y += 40.0f;
        fact(x, y, 620.0f, tr("Driver rating"), number(std::llround(m_account.rating)), tok::Paint); y += 40.0f;
        fact(x, y, 620.0f, tr("Safety rating"), decimals(m_account.safety, 2), tok::Paint); y += 64.0f;
        y = paragraph(Font::Regular, tok::SizeBody, x, y, tok::TextWidth, tr("This is your account from the browser game. Races in this version do not count for it yet."), tok::Dust) + 36.0f;
        if (entry(1, x, y, tr("Sign out"))) m_host.signOut();
    }
    else
    {
        float y = 280.0f;
        const float w = 620.0f;
        field(1, x, y, w, tr("E-mail"), "mail", m_mail, false, [this](const std::string& v) { m_mail = v; }); y += tok::RowPitch;
        field(2, x, y, w, tr("Password"), "password", m_password, true, [this](const std::string& v) { m_password = v; }); y += tok::RowPitch;
        field(3, x, y, w, tr("Code from your authenticator"), "totp", m_code, false, [this](const std::string& v) { m_code = v; }); y += tok::RowPitch + 6.0f;
        if (entry(4, x, y, tr("Sign in"), !m_mail.empty() && !m_password.empty()) && !m_mail.empty() && !m_password.empty()) { m_host.signIn(m_mail, m_password, m_code); m_password.clear(); m_code.clear(); }
        y += 84.0f;
        field(5, x, y, w, tr("Or your recovery code"), "recovery", m_recovery, true, [this](const std::string& v) { m_recovery = v; }); y += tok::RowPitch + 6.0f;
        if (entry(6, x, y, tr("Sign in with the code"), !m_recovery.empty()) && !m_recovery.empty()) { m_host.signInWithCode(m_recovery); m_recovery.clear(); }
        y += 60.0f;
        if (!m_accountNote.empty()) { text(Font::Medium, tok::SizeBody, x, y, tr(m_accountNote), tok::Sodium); y += 36.0f; }
        paragraph(Font::Regular, tok::SizeBody, x + w + 120.0f, 280.0f, 480.0f, tr("The same account as in the browser game. You make a new one, change its password and turn on the second step there."), tok::Dust);
    }
    if (pressed(Key::Back)) { m_used = true; back(); return; }
    if (m_careerPage == 2) prompt(Key::Accept, m_edit.active ? tr("Done") : tr("Choose"));
    prompt(Key::Next, tr("Page"));
    prompt(Key::Back, m_edit.active ? tr("Cancel") : tr("Back"));
}

// ---------------------------------------------------------------------------------------------------- settings

void Ui::settingRow(int& row, float x, float& y, float w, const char* id, const char* name, const char* help, std::string& outHelp)
{
    const std::vector<std::string> values = m_host.choices(id);
    if (values.empty()) return;
    const int count = static_cast<int>(values.size()), chosen = cycled(m_host.choice(id), 0, count);
    if (const int step = option(row, x, y, w, tr(name), tr(values[static_cast<std::size_t>(chosen)]))) m_host.choose(id, cycled(chosen, step, count));
    if (focusedRow(row)) outHelp = tr(help);
    ++row;
    y += tok::RowPitch;
}

void Ui::screenSettings()
{
    if (m_inGame) shade(0.90f, 0.55f, 0.5f, 0.5f, 0.70f);
    else { showCurrentCar(); shade(0.90f, 0.55f, 0.5f, 0.5f, 0.70f); }
    header(tr("Settings"));
    static const char* const sections[] = {"Picture", "Sound", "Controls and wheel", "Driving help", "Language and access", "About"};
    const int sectionCount = 6;
    Profile& p = m_profile;
    // rows 0 and up are the settings on the right, 100 and up the sections on the left
    if (!m_settingsInside && m_view.row < 100 && m_clickRow < 0 && !m_moved) m_view.row = 100 + m_settingsSection;
    m_settingsInside = m_view.row < 100;
    const auto change = [this](int to) { m_settingsSection = to; m_view.row = 100 + to; m_settingsInside = false; m_used = true; };
    if (pressed(Key::Previous) || pressed(Key::Next)) change(cycled(m_settingsSection, pressed(Key::Previous) ? -1 : 1, sectionCount));
    else if (!m_settingsInside && (pressed(Key::Up) || pressed(Key::Down))) change(cycled(m_settingsSection, pressed(Key::Up) ? -1 : 1, sectionCount));
    float y = 236.0f;
    for (int i = 0; i < sectionCount; ++i)
    {
        const bool here = i == m_settingsSection;
        if (here && m_settingsInside) { text(Font::Name, 28.0f, tok::MarginX, y, tr(sections[i]), tok::Paint); area(sections[i], tok::MarginX - tok::FocusGap, y - 38.0f, 400.0f, 54.0f, 100 + i); }
        else
        {
            const bool focused = focusedRow(100 + i);
            text(Font::Name, 28.0f, tok::MarginX, y, tr(sections[i]), focused || here ? tok::Paint : tok::Paint.alpha(0.55f));
            if (focused) focusBar(tok::MarginX, y - 26.0f, 32.0f);
            area(sections[i], tok::MarginX - tok::FocusGap, y - 38.0f, 400.0f, 54.0f, 100 + i);
        }
        if (m_clickRow == 100 + i) change(i);
        y += 56.0f;
    }

    const float x = 580.0f, limit = m_w - tok::MarginX - x, w = limit < 820.0f ? limit : 820.0f;
    std::string help;
    int row = 0;
    y = 236.0f;
    const auto toggle = [&](const char* name, const char* what, bool& value) {
        if (option(row, x, y, w, tr(name), value ? tr("On") : tr("Off"))) { value = !value; saveNow(); m_host.applyHelp(p.help); }
        if (focusedRow(row)) help = tr(what);
        ++row;
        y += tok::RowPitch;
    };
    switch (m_settingsSection)
    {
    case 0:
        settingRow(row, x, y, w, "quality", "Picture quality", "One step for shadows, light, distance and textures together.", help);
        settingRow(row, x, y, w, "window", "Display", "Full screen without a border is the quickest to switch away from.", help);
        settingRow(row, x, y, w, "resolution", "Resolution", "The size of the picture when the game has the whole screen.", help);
        settingRow(row, x, y, w, "scale", "Sharpness of the 3D picture", "Lower draws the world smaller and enlarges it: more frames, less detail. Menus stay sharp.", help);
        settingRow(row, x, y, w, "frames", "Frames per second", "A limit keeps the computer cooler and quieter.", help);
        settingRow(row, x, y, w, "vsync", "Wait for the screen", "Stops the picture from tearing. The steering answers a little later.", help);
        settingRow(row, x, y, w, "automatic", "Choose for me", "Measures this computer for a moment and picks the quality.", help);
        break;
    case 1:
    {
        const auto loud = [&](const char* name, const char* what, int& value) {
            if (const int step = option(row, x, y, w, tr(name), std::to_string(value * 10) + " %")) { value = value + step < 0 ? 0 : value + step > 10 ? 10 : value + step; saveNow(); m_host.choose("volume", 0); }
            if (focusedRow(row)) help = tr(what);
            ++row;
            y += tok::RowPitch;
        };
        loud("Everything", "The volume of the whole game.", p.volume);
        loud("Your engine", "How loud your own engine is.", p.engineVolume);
        break;
    }
    case 2:
    {
        static const char* const keys[][3] = {
            {"Throttle", "W", "RT"}, {"Brake, reverse", "S", "LT"}, {"Steering", "A, D", "Left stick"}, {"Handbrake", "Space", "A"},
            {"Gear up", "E", "RB"}, {"Gear down", "Q", "LB"}, {"Back on the road", "R", "B"}, {"Camera", "C", "Right stick click"}, {"Menu", "Esc, P", "Menu"}};
        textRight(Font::Regular, tok::SizeSmall, x + w * 0.68f, y - 4.0f, tr("Keyboard"), tok::Dust);
        textRight(Font::Regular, tok::SizeSmall, x + w, y - 4.0f, tr("Gamepad"), tok::Dust);
        y += 40.0f;
        for (const auto& k : keys)
        {
            text(Font::Medium, tok::SizeRow, x, y, tr(k[0]), tok::Paint);
            textRight(Font::Medium, tok::SizeRow, x + w * 0.68f, y, tr(k[1]), tok::Paint);
            textRight(Font::Medium, tok::SizeRow, x + w, y, tr(k[2]), tok::Paint);
            box(x, y + 17.0f, w, 1.0f, tok::Line);
            y += 50.0f;
        }
        help = tr("The keys cannot be changed in this version yet, and steering wheels do not work in it.");
        break;
    }
    case 3:
    {
        const auto same = [](const DrivingHelp& a, const DrivingHelp& b) { return a.abs == b.abs && a.traction == b.traction && a.stability == b.stability && a.automatic == b.automatic && a.steering == b.steering; };
        const DrivingHelp presets[3] = {{true, true, true, true, 2}, {true, true, true, true, 1}, {true, false, false, false, 0}};     // web/src/assists.ts
        static const char* const presetNames[] = {"Beginner", "Intermediate", "Expert", "Your own"};
        int preset = 3;
        for (int i = 0; i < 3; ++i) if (same(p.help, presets[i])) preset = i;
        if (const int step = option(row, x, y, w, tr("Help"), tr(presetNames[preset]))) { p.help = presets[preset == 3 ? 1 : cycled(preset, step, 3)]; saveNow(); m_host.applyHelp(p.help); }
        if (focusedRow(row)) help = tr("Sets everything below at once. Less help is faster once you know the car.");
        ++row; y += tok::RowPitch;
        toggle("Brakes do not lock (ABS)", "You can steer while you brake hard.", p.help.abs);
        toggle("Wheels do not spin (TC)", "Takes power away when the driven wheels slip.", p.help.traction);
        toggle("Stability", "Brakes single wheels when the car starts to turn too far.", p.help.stability);
        toggle("Automatic gears", "Off: you change gear with E and Q, or with the shoulder buttons.", p.help.automatic);
        static const char* const steering[] = {"Off", "A little", "Strong"};
        if (const int step = option(row, x, y, w, tr("Steering help"), tr(steering[p.help.steering]))) { p.help.steering = cycled(p.help.steering, step, 3); saveNow(); m_host.applyHelp(p.help); }
        if (focusedRow(row)) help = tr("Keeps the front tyres from being turned further than they can grip.");
        ++row; y += tok::RowPitch;
        break;
    }
    case 4:
    {
        int language = 0;
        for (int i = 0; i < 5; ++i) if (p.language == Languages[i][0]) language = i;
        if (const int step = option(row, x, y, w, tr("Language"), Languages[language][1])) { p.language = Languages[cycled(language, step, 5)][0]; loadLanguage(); saveNow(); }
        if (focusedRow(row)) help = tr("The language of the menus.");
        ++row; y += tok::RowPitch;
        static const char* const sizes[] = {"Small", "Normal", "Large", "Very large"};
        if (const int step = option(row, x, y, w, tr("Size of the menus"), tr(sizes[p.uiScale]))) { p.uiScale = cycled(p.uiScale, step, 4); saveNow(); }
        if (focusedRow(row)) help = tr("Makes all texts and lists larger or smaller.");
        ++row; y += tok::RowPitch;
        toggle("Less movement", "Menus and pictures change at once instead of sliding and fading.", p.reduceMotion);
        break;
    }
    default:
    {
        y = paragraph(Font::Regular, tok::SizeBody, x, y, 720.0f, tr("Open Grid is a free racing simulator with real cities at full size. The code is open source (Apache 2.0)."), tok::Paint) + 14.0f;
        y = paragraph(Font::Regular, tok::SizeBody, x, y, 720.0f, tr("The maps are made from OpenStreetMap data, \xC2\xA9 OpenStreetMap contributors (ODbL). All other sources, car makers and fonts are named in the credits."), tok::Dust) + 14.0f;
        y = paragraph(Font::Regular, tok::SizeBody, x, y, 720.0f, tr("The cars are not affiliated with any car maker."), tok::Dust) + 40.0f;
        static const char* const links[][2] = {{"Website", "https://open-grid.racing/"}, {"Credits and source code", "https://github.com/Konstantinos-Chatzistavrou/Open-Grid/blob/main/CREDITS.md"}, {"Privacy", "https://open-grid.racing/privacy.html"}, {"Terms", "https://open-grid.racing/terms.html"}};
        for (const auto& link : links)
        {
            if (entry(row, x, y, tr(link[0]))) m_host.openLink(link[1]);
            if (focusedRow(row)) help = tr("Opens in your browser.");
            ++row; y += tok::MenuPitch;
        }
        break;
    }
    }
    if (m_settingsInside)
    {
        if (row == 0) m_view.row = 100 + m_settingsSection;
        else moveRows(row);
    }
    else if (row > 0 && (pressed(Key::Right) || pressed(Key::Accept))) { m_view.row = 0; m_settingsInside = true; m_used = true; }
    if (!help.empty()) paragraph(Font::Regular, tok::SizeBody, x, y + 24.0f, 720.0f, help, tok::Dust);

    if (pressed(Key::Back))
    {
        m_used = true;
        if (m_settingsInside) { m_view.row = 100 + m_settingsSection; m_settingsInside = false; }
        else { back(); return; }
    }
    prompt(Key::Accept, m_settingsInside ? tr("Change") : tr("Open"));
    prompt(Key::Next, tr("Section"));
    prompt(Key::Back, tr("Back"));
}

// ---------------------------------------------------------------------------------------------------- pause, results, loading

void Ui::screenPause()
{
    shade(0.94f, 0.0f, 0.2f, 0.45f);
    text(Font::Wordmark, 56.0f, tok::MarginX - 2.0f, 108.0f, "OPEN GRID", tok::Paint);
    text(Font::Title, tok::SizeTitle, tok::MarginX, 300.0f, m_racing ? tr("Race paused") : tr("Paused"), tok::Paint);
    const CityInfo* here = city(m_profile.city);
    text(Font::Regular, tok::SizeBody, tok::MarginX, 340.0f, m_racing ? tr("{0}, {1} laps", here->name, std::to_string(m_profile.race.laps)) : here->name, tok::Dust);
    const std::string labels[] = {tr("Resume"), tr("Cities"), m_racing ? tr("Restart the race") : tr("Back to the start"), tr("Settings"), tr("Leave to the menu")};
    moveRows(5);
    float y = 440.0f;
    int chosen = -1;
    for (int i = 0; i < 5; ++i) { if (entry(i, tok::MarginX, y, labels[i])) chosen = i; y += tok::MenuPitch; }
    if (pressed(Key::Back) || pressed(Key::Menu)) { m_used = true; chosen = 0; }
    switch (chosen)
    {
    case 0: m_host.resume(); return;
    case 1: push(Screen::Cities); return;
    case 2: m_host.restart(); return;
    case 3: push(Screen::Settings); return;
    case 4: if (m_racing) ask(tr("Leave the race?"), tr("This race will not count."), tr("Leave the race"), [this]() { m_host.leave(); }); else { m_host.leave(); return; } break;
    default: break;
    }
    prompt(Key::Accept, tr("Choose"));
    prompt(Key::Back, tr("Resume"));
}

void Ui::screenResults()
{
    shade(0.92f, 0.30f, 0.4f, 0.6f, 0.35f);
    const RaceSetup& r = m_profile.race;
    const CityInfo* here = city(r.city);
    header((here ? here->name : r.city) + ", " + (r.laps == 1 ? tr("1 lap") : tr("{0} laps", std::to_string(r.laps))));
    const float x = tok::MarginX;
    const bool others = m_result.rows.size() > 1;
    // with nobody else on the road a place would mean nothing: the time is the result
    if (others) text(Font::Title, tok::SizePlace, x - 8.0f, 374.0f, std::to_string(m_result.place) + ".", tok::Paint);
    else text(Font::Title, 150.0f, x - 6.0f, 380.0f, clock(m_result.seconds), tok::Paint);
    float y = 440.0f;
    if (m_newRecord && m_oldRecord > 0.0) text(Font::Name, 28.0f, x, y, tr("Your best time, {0} s faster than before", decimals(m_oldRecord - m_result.seconds, 2)), tok::Sodium);
    else if (m_newRecord) text(Font::Name, 28.0f, x, y, tr("Your first time on this route"), tok::Sodium);
    else if (m_oldRecord > 0.0) text(Font::Name, 28.0f, x, y, tr("{0} s behind your best time", decimals(m_result.seconds - m_oldRecord, 2)), tok::Dust);
    y += 64.0f;
    if (others) for (std::size_t i = 0; i < m_result.rows.size() && y < m_h - 330.0f; ++i)
    {
        const RaceRow& row = m_result.rows[i];
        text(Font::Medium, tok::SizeRow, x, y, std::to_string(i + 1), row.you ? tok::Paint : tok::Dust);
        text(Font::Medium, tok::SizeRow, x + 60.0f, y, row.name, row.you ? tok::Paint : tok::Paint.alpha(0.75f), 380.0f);
        textRight(Font::Medium, tok::SizeRow, x + 700.0f, y, row.finished ? clock(row.seconds) : tr("Did not finish"), row.you ? tok::Paint : tok::Dust);
        box(x, y + 17.0f, 700.0f, 1.0f, tok::Line);
        y += 48.0f;
    }
    else
    {
        fact(x, y, 620.0f, tr("Best lap"), clock(m_result.bestLap), tok::Paint); y += 40.0f;
        if (const CarInfo* mine = car(m_profile.car)) { fact(x, y, 620.0f, tr("Car"), mine->name, tok::Paint); y += 40.0f; }
        fact(x, y, 620.0f, tr("Weather"), tr(WeatherNames[r.weather]), tok::Paint); y += 40.0f;
    }
    y += 20.0f;
    text(Font::Regular, tok::SizeBody, x, y, m_result.credits > 0 ? tr("You earned {0} XP and {1} Cr.", number(m_result.xp), number(m_result.credits)) : tr("You earned {0} XP.", number(m_result.xp)), tok::Sodium);
    moveRows(3);
    const float base = m_h - 104.0f - tok::ActionHeight;
    const float after = x + width(Font::SemiBold, 24.0f, tr("Again")) + 72.0f + 72.0f;
    if (action(0, x, base, tr("Again"))) { m_host.race(m_profile.race); return; }
    if (entry(1, after, base + 43.0f, tr("Next race"))) { open(Screen::Home); push(Screen::Race); return; }
    if (entry(2, after + width(Font::Name, tok::SizeMenu, tr("Next race")) + 90.0f, base + 43.0f, tr("Menu"))) { m_host.leave(); return; }
    if (pressed(Key::Left) || pressed(Key::Right)) { m_view.row = cycled(m_view.row, pressed(Key::Left) ? -1 : 1, 3); m_used = true; }
    if (pressed(Key::Back)) { m_used = true; m_host.leave(); return; }
    prompt(Key::Accept, tr("Choose"));
    prompt(Key::Back, tr("Menu"));
}

void Ui::screenLoading()
{
    m_alpha = 1.0f; m_shift = 0.0f;
    DrawCmd ground;
    ground.w = m_w; ground.h = m_h; ground.color = tok::Road;
    m_list.push_back(ground);
    const StreetGrid& map = grid(m_loadingCity);
    const float x = m_w * 0.36f, w = m_w - tok::MarginX - x, h = m_h - 2.0f * tok::MarginY;
    const float shown = ease("loading", m_loadingDone * 1000.0f, 0.4f) / 1000.0f;
    const Placing at = map.valid ? wholeCity(map, x, tok::MarginY, w, h, 0.5f) : Placing();
    streets(map, at, 1.0f, 0.16f, false);       // the whole city faint, and what is loaded bright on top
    streets(map, at, shown, 1.0f, false);
    text(Font::Wordmark, 56.0f, tok::MarginX - 2.0f, 108.0f, "OPEN GRID", tok::Paint);
    const CityInfo* there = city(m_loadingCity);
    float size = tok::SizeTitle;
    const std::string name = there ? there->name : m_loadingCity;
    while (size > 40.0f && width(Font::Title, size, name) > m_w * 0.36f) size -= 4.0f;
    text(Font::Title, size, tok::MarginX, m_h - 200.0f, name, tok::Paint);
    if (!map.valid)     // no street grid to fill: a line does the job
    {
        box(tok::MarginX, m_h - 176.0f, 480.0f, 3.0f, tok::Line);
        box(tok::MarginX, m_h - 176.0f, 480.0f * shown, 3.0f, tok::Paint);
    }
    std::size_t pick = 0;
    for (const char c : m_loadingCity) pick += static_cast<unsigned char>(c);
    paragraph(Font::Regular, tok::SizeBody, tok::MarginX, m_h - 140.0f, 420.0f, tr(Hints[pick % 6]), tok::Dust);
}

void Ui::drawReadout()
{
    const Readout& r = m_readout;
    if (!r.shown) return;
    const float right = m_w - tok::MarginX;
    gradient(0.0f, m_h - 240.0f, m_w, 240.0f, tok::Road.alpha(0.0f), tok::Road.alpha(0.60f), true);
    const float unit = width(Font::Medium, tok::SizeBody, "km/h");
    textRight(Font::Medium, tok::SizeBody, right, m_h - 64.0f, "km/h", tok::Dust);
    textRight(Font::Title, 96.0f, right - unit - 14.0f, m_h - 64.0f, std::to_string(r.kmh), tok::Paint);
    textRight(Font::Name, tok::SizeSection, right, m_h - 100.0f, r.gear, tok::Paint);
    if (!r.racing) return;
    gradient(0.0f, 0.0f, m_w, 260.0f, tok::Road.alpha(0.60f), tok::Road.alpha(0.0f), true);
    text(Font::Medium, tok::SizeRow, tok::MarginX, 88.0f, tr("Lap {0} of {1}", std::to_string(r.lap), std::to_string(r.laps)), tok::Paint);
    text(Font::Title, tok::SizeTitle, tok::MarginX - 3.0f, 160.0f, r.time > 0.0 ? clock(r.time) : std::string("0:00.000"), tok::Paint);
    if (r.last > 0.0) text(Font::Medium, tok::SizeBody, tok::MarginX, 194.0f, tr("Last lap") + "  " + clock(r.last), tok::Dust);
    if (r.best > 0.0) text(Font::Medium, tok::SizeBody, tok::MarginX, 224.0f, tr("Best lap") + "  " + clock(r.best), r.best >= r.last ? tok::Sodium : tok::Dust);
    if (r.countdown > 0.0) m_started = m_now;
    const float since = static_cast<float>(m_now - m_started);
    if (r.countdown <= 0.0 && since > 1.0f) return;
    const std::string big = r.countdown > 0.0 ? std::to_string(static_cast<int>(std::ceil(r.countdown))) : tr("Go");
    text(Font::Title, tok::SizePlace, (m_w - width(Font::Title, tok::SizePlace, big)) * 0.5f, m_h * 0.42f, big, tok::Paint.alpha(r.countdown > 0.0 ? 1.0f : 1.0f - since));
}
} // namespace ogui
