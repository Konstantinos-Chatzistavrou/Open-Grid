// Apache-2.0: colours, type sizes, spacing and timing of the Open Grid interface (docs/ui_design.md), in this one place.
//
// All lengths are in design units: 1080 of them are the height of the window. Nothing here includes Unreal, so that
// tools/ue5/preview_ui.py can draw the screens with the same numbers on a computer without the engine.
#pragma once

#include <cstdint>

namespace ogui
{
/** sRGB colour, 0..1 */
struct Color
{
    float r = 0.0f, g = 0.0f, b = 0.0f, a = 1.0f;
    constexpr Color alpha(float inAlpha) const { return Color{r, g, b, a * inAlpha}; }
};
constexpr Color hex(std::uint32_t rgb, float a = 1.0f)
{
    return Color{static_cast<float>((rgb >> 16) & 255u) / 255.0f, static_cast<float>((rgb >> 8) & 255u) / 255.0f, static_cast<float>(rgb & 255u) / 255.0f, a};
}

/** the .ttf files in ue5/Content/UI/Fonts, in this order */
enum class Font : std::uint8_t { Title, Name, Regular, Medium, SemiBold, Wordmark, Japanese, Count };
constexpr const char* FontFiles[] = {"Archivo-Title.ttf", "Archivo-Name.ttf", "Barlow-Regular.ttf", "Barlow-Medium.ttf", "Barlow-SemiBold.ttf", "BarlowCondensed-BlackItalic.ttf", "MPLUS1p-Medium-Subset.ttf"};
static_assert(sizeof(FontFiles) / sizeof(FontFiles[0]) == static_cast<unsigned>(Font::Count), "one file for every font");

namespace tok
{
constexpr Color Road = hex(0x0E1012);        // behind everything
constexpr Color Kerb = hex(0x1A1D20);        // raised areas
constexpr Color Paint = hex(0xF1EFEA);       // text, lines
constexpr Color Line = hex(0xF1EFEA, 0.14f); // thin lines
constexpr Color Dust = hex(0xA9A8A3);        // secondary text
constexpr Color Signal = hex(0xFF1F14);      // focus bar and the one main action, nothing else
constexpr Color Sodium = hex(0xFFB454);      // money, experience, records, warnings
constexpr Color Go = hex(0x46C07A);          // done

constexpr float Height = 1080.0f;            // design height of the window
constexpr float MinWidth = 1500.0f;          // a narrower window makes everything smaller instead of cutting it off

constexpr float SizeTitle = 72.0f, SizeSection = 40.0f, SizeMenu = 34.0f, SizeBody = 22.0f, SizeRow = 24.0f, SizeSmall = 18.0f;
constexpr float SizeWordmark = 92.0f, SizePlace = 200.0f;

constexpr float S1 = 8.0f, S2 = 16.0f, S3 = 24.0f, S4 = 40.0f, S5 = 64.0f, S6 = 104.0f;
constexpr float MarginX = S6, MarginY = S5;

constexpr float MenuPitch = 58.0f;           // menu entries, baseline to baseline
constexpr float RowPitch = 54.0f;            // settings and race rows
constexpr float FocusBar = 6.0f;             // width of the red bar
constexpr float FocusGap = 22.0f;            // from the bar to the text
constexpr float TextWidth = 560.0f;          // about 60 letters of body text
constexpr float ActionHeight = 64.0f;        // the main action

constexpr float FocusTime = 0.09f;           // the focus bar moves
constexpr float ScreenTime = 0.22f;          // a screen comes in, a picture fades over
constexpr float TextDelay = 0.04f, TextMove = 16.0f;
constexpr float GridTime = 0.70f;            // a street grid draws itself

constexpr float RoadWidth[3] = {3.0f, 1.7f, 1.0f};      // main road, street, lane
constexpr float RoadAlpha[3] = {0.95f, 0.55f, 0.28f};
constexpr float RouteWidth = 6.0f;
} // namespace tok
} // namespace ogui
