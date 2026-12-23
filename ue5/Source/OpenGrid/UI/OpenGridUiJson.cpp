// Apache-2.0
#include "OpenGridUiJson.h"

#include <cmath>
#include <cstdio>
#include <cstdlib>

namespace ogui
{
namespace
{
/** reads one JSON text; stops at the first mistake */
struct JsonReader
{
    const std::string& src;
    std::size_t pos = 0;
    bool ok = true;

    explicit JsonReader(const std::string& source) : src(source) {}

    void space() { while (pos < src.size() && (src[pos] == ' ' || src[pos] == '\n' || src[pos] == '\r' || src[pos] == '\t')) ++pos; }
    bool take(char c) { space(); if (pos < src.size() && src[pos] == c) { ++pos; return true; } return false; }
    bool word(const char* w)
    {
        std::size_t n = 0;
        while (w[n] != '\0') { if (pos + n >= src.size() || src[pos + n] != w[n]) return false; ++n; }
        pos += n;
        return true;
    }
    unsigned hex4()
    {
        unsigned v = 0;
        for (int i = 0; i < 4; ++i)
        {
            const char c = pos < src.size() ? src[pos++] : 'x';
            const int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
            if (d < 0) { ok = false; return 0; }
            v = v * 16u + static_cast<unsigned>(d);
        }
        return v;
    }
    static void utf8(std::string& out, unsigned c)
    {
        if (c < 0x80) out += static_cast<char>(c);
        else if (c < 0x800) { out += static_cast<char>(0xC0 | (c >> 6)); out += static_cast<char>(0x80 | (c & 63)); }
        else if (c < 0x10000) { out += static_cast<char>(0xE0 | (c >> 12)); out += static_cast<char>(0x80 | ((c >> 6) & 63)); out += static_cast<char>(0x80 | (c & 63)); }
        else { out += static_cast<char>(0xF0 | (c >> 18)); out += static_cast<char>(0x80 | ((c >> 12) & 63)); out += static_cast<char>(0x80 | ((c >> 6) & 63)); out += static_cast<char>(0x80 | (c & 63)); }
    }
    std::string string()
    {
        std::string out;
        while (pos < src.size())
        {
            const char c = src[pos++];
            if (c == '"') return out;
            if (c != '\\') { out += c; continue; }
            const char e = pos < src.size() ? src[pos++] : '\0';
            switch (e)
            {
            case 'n': out += '\n'; break;
            case 't': out += '\t'; break;
            case 'r': out += '\r'; break;
            case 'b': case 'f': break;
            case 'u':
            {
                unsigned u = hex4();
                if (u >= 0xD800 && u < 0xDC00 && word("\\u")) u = 0x10000 + ((u - 0xD800) << 10) + ((hex4() - 0xDC00) & 0x3FF);
                utf8(out, u);
                break;
            }
            case '"': case '\\': case '/': out += e; break;
            default: ok = false; return out;
            }
        }
        ok = false;
        return out;
    }
    Json value(int depth)
    {
        space();
        if (depth > 32 || pos >= src.size()) { ok = false; return Json(); }
        const char c = src[pos];
        if (c == '{')
        {
            ++pos;
            Json out = Json::object();
            if (take('}')) return out;
            do
            {
                if (!take('"')) { ok = false; return Json(); }
                std::string key = string();
                if (!ok || !take(':')) { ok = false; return Json(); }
                out.keys.push_back(std::move(key));
                out.items.push_back(value(depth + 1));
            } while (ok && take(','));
            if (!take('}')) ok = false;
            return out;
        }
        if (c == '[')
        {
            ++pos;
            Json out = Json::array();
            if (take(']')) return out;
            do out.items.push_back(value(depth + 1)); while (ok && take(','));
            if (!take(']')) ok = false;
            return out;
        }
        if (c == '"') { ++pos; return Json(string()); }
        if (word("true")) return Json(true);
        if (word("false")) return Json(false);
        if (word("null")) return Json();
        const char* begin = src.c_str() + pos;
        char* end = nullptr;
        const double v = std::strtod(begin, &end);
        if (end == begin || !std::isfinite(v)) { ok = false; return Json(); }
        pos += static_cast<std::size_t>(end - begin);
        return Json(v);
    }
};

void printText(std::string& out, const std::string& s)
{
    out += '"';
    for (const char c : s)
    {
        if (c == '"' || c == '\\') { out += '\\'; out += c; }
        else if (c == '\n') out += "\\n";
        else if (static_cast<unsigned char>(c) < 0x20) { char code[8]; std::snprintf(code, sizeof(code), "\\u%04x", static_cast<unsigned>(static_cast<unsigned char>(c))); out += code; }
        else out += c;
    }
    out += '"';
}

void printValue(std::string& out, const Json& j)
{
    switch (j.kind)
    {
    case Json::Kind::Null: out += "null"; break;
    case Json::Kind::Bool: out += j.number != 0.0 ? "true" : "false"; break;
    case Json::Kind::Number: { char digits[40]; std::snprintf(digits, sizeof(digits), "%.10g", j.number); out += digits; break; }
    case Json::Kind::String: printText(out, j.text); break;
    case Json::Kind::Array:
        out += '[';
        for (std::size_t i = 0; i < j.items.size(); ++i) { if (i) out += ','; printValue(out, j.items[i]); }
        out += ']';
        break;
    case Json::Kind::Object:
        out += '{';
        for (std::size_t i = 0; i < j.items.size(); ++i) { if (i) out += ','; printText(out, j.keys[i]); out += ':'; printValue(out, j.items[i]); }
        out += '}';
        break;
    }
}
} // namespace

const Json& Json::none()
{
    static const Json empty;
    return empty;
}

Json Json::parse(const std::string& source)
{
    JsonReader reader(source);
    if (source.size() >= 3 && source.compare(0, 3, "\xEF\xBB\xBF") == 0) reader.pos = 3;
    Json out = reader.value(0);
    reader.space();
    return reader.ok && reader.pos == source.size() ? out : Json();
}

std::string Json::print() const
{
    std::string out;
    printValue(out, *this);
    return out;
}
} // namespace ogui
