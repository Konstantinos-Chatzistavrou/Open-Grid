// Apache-2.0: a small JSON reader and writer for the files of the interface (lists, street grids, translations, the saved
// menu). It has no engine types, so the interface can be tested without Unreal; broken input gives an empty value.
#pragma once

#include <cstddef>
#include <string>
#include <utility>
#include <vector>

namespace ogui
{
class Json
{
public:
    enum class Kind { Null, Bool, Number, String, Array, Object };

    Kind kind = Kind::Null;
    double number = 0.0;                                    // also 0/1 for a Bool
    std::string text;
    std::vector<Json> items;                                // Array: values; Object: values of keys[i]
    std::vector<std::string> keys;

    Json() = default;
    Json(double v) : kind(Kind::Number), number(v) {}
    Json(int v) : kind(Kind::Number), number(v) {}
    Json(bool v) : kind(Kind::Bool), number(v ? 1.0 : 0.0) {}
    Json(std::string v) : kind(Kind::String), text(std::move(v)) {}
    Json(const char* v) : kind(Kind::String), text(v) {}
    static Json array() { Json j; j.kind = Kind::Array; return j; }
    static Json object() { Json j; j.kind = Kind::Object; return j; }

    bool isArray() const { return kind == Kind::Array; }
    bool isObject() const { return kind == Kind::Object; }
    std::size_t size() const { return items.size(); }

    /** value of a key, or an empty value */
    const Json& operator[](const char* key) const
    {
        for (std::size_t i = 0; i < keys.size(); ++i) if (keys[i] == key) return items[i];
        return none();
    }
    const Json& operator[](const std::string& key) const { return (*this)[key.c_str()]; }
    const Json& at(std::size_t i) const { return i < items.size() ? items[i] : none(); }
    bool has(const char* key) const { return (*this)[key].kind != Kind::Null; }

    void set(const std::string& key, Json value)
    {
        kind = Kind::Object;
        for (std::size_t i = 0; i < keys.size(); ++i) if (keys[i] == key) { items[i] = std::move(value); return; }
        keys.push_back(key);
        items.push_back(std::move(value));
    }
    void push(Json value) { kind = Kind::Array; items.push_back(std::move(value)); }

    std::string str(const char* otherwise = "") const { return kind == Kind::String ? text : std::string(otherwise); }
    double num(double otherwise = 0.0) const { return kind == Kind::Number || kind == Kind::Bool ? number : otherwise; }
    int whole(int otherwise = 0) const
    {
        const double v = num(otherwise);
        return v > 2.0e9 ? 2000000000 : v < -2.0e9 ? -2000000000 : static_cast<int>(v);
    }
    bool truth(bool otherwise = false) const { return kind == Kind::Bool || kind == Kind::Number ? number != 0.0 : otherwise; }

    /** an empty value when the text is not valid JSON */
    static Json parse(const std::string& source);
    std::string print() const;

private:
    static const Json& none();
};
} // namespace ogui
