// Apache-2.0: see SOpenGridMenu.h
#include "SOpenGridMenu.h"

#include "Fonts/FontMeasure.h"
#include "Framework/Application/SlateApplication.h"
#include "HAL/IConsoleManager.h"
#include "InputCoreTypes.h"
#include "Layout/WidgetPath.h"
#include "Misc/Paths.h"
#include "OpenGridMenuSubsystem.h"
#include "Rendering/DrawElements.h"
#include "Rendering/SlateLayoutTransform.h"
#include "Rendering/SlateRenderer.h"
#include "Styling/CoreStyle.h"

namespace OpenGridUiPaint
{
/** Slate names a gradient after its bands, not after the direction in which the colour changes. If the dark edges of the
    menu are turned by 90 degrees, og.ui.TurnGradients 1 puts them right (docs/ue5_ui.md, first run). */
TAutoConsoleVariable<int32> TurnGradients(TEXT("og.ui.TurnGradients"), 0, TEXT("1 turns the dark edges of the menu by 90 degrees"));

/** a font size in design units is the height of the em square in pixels; Slate wants points at 96 dpi */
constexpr float PointsPerPixel = 72.0f / 96.0f;

float ToLinear(float V) { return V <= 0.04045f ? V / 12.92f : FMath::Pow((V + 0.055f) / 1.055f, 2.4f); }
FLinearColor Linear(const ogui::Color& C) { return FLinearColor(ToLinear(C.r), ToLinear(C.g), ToLinear(C.b), C.a); }

TSharedRef<FSlateFontMeasure> Measure() { return FSlateApplication::Get().GetRenderer()->GetFontMeasureService(); }
FString Text(const std::string& S) { return FString(UTF8_TO_TCHAR(S.c_str())); }

bool FindKey(const FKey& Key, ogui::Key& Out)
{
    struct FRow { FKey From; ogui::Key To; };
    static const FRow Rows[] = {
        {EKeys::Up, ogui::Key::Up}, {EKeys::Down, ogui::Key::Down}, {EKeys::Left, ogui::Key::Left}, {EKeys::Right, ogui::Key::Right},
        {EKeys::Enter, ogui::Key::Accept}, {EKeys::SpaceBar, ogui::Key::Accept}, {EKeys::Escape, ogui::Key::Back},
        {EKeys::Q, ogui::Key::Previous}, {EKeys::E, ogui::Key::Next}, {EKeys::F, ogui::Key::Extra}, {EKeys::P, ogui::Key::Menu},
        {EKeys::W, ogui::Key::Up}, {EKeys::S, ogui::Key::Down}, {EKeys::A, ogui::Key::Left}, {EKeys::D, ogui::Key::Right},
        {EKeys::PageUp, ogui::Key::Previous}, {EKeys::PageDown, ogui::Key::Next}, {EKeys::Tab, ogui::Key::Next}, {EKeys::BackSpace, ogui::Key::Back},
        {EKeys::Gamepad_DPad_Up, ogui::Key::Up}, {EKeys::Gamepad_DPad_Down, ogui::Key::Down},
        {EKeys::Gamepad_DPad_Left, ogui::Key::Left}, {EKeys::Gamepad_DPad_Right, ogui::Key::Right},
        {EKeys::Gamepad_LeftStick_Up, ogui::Key::Up}, {EKeys::Gamepad_LeftStick_Down, ogui::Key::Down},
        {EKeys::Gamepad_LeftStick_Left, ogui::Key::Left}, {EKeys::Gamepad_LeftStick_Right, ogui::Key::Right},
        {EKeys::Gamepad_FaceButton_Bottom, ogui::Key::Accept}, {EKeys::Gamepad_FaceButton_Right, ogui::Key::Back},
        {EKeys::Gamepad_FaceButton_Left, ogui::Key::Extra}, {EKeys::Gamepad_LeftShoulder, ogui::Key::Previous},
        {EKeys::Gamepad_RightShoulder, ogui::Key::Next}, {EKeys::Gamepad_Special_Right, ogui::Key::Menu},
    };
    for (const FRow& Row : Rows)
    {
        if (Row.From == Key) { Out = Row.To; return true; }
    }
    return false;
}
/** keys that are letters or editing keys while the player writes into a field */
bool FindKeyWhileTyping(const FKey& Key, ogui::Key& Out)
{
    if (Key == EKeys::BackSpace) { Out = ogui::Key::Erase; return true; }
    if (Key == EKeys::Enter) { Out = ogui::Key::Accept; return true; }
    if (Key == EKeys::Escape) { Out = ogui::Key::Back; return true; }
    if (Key == EKeys::Up) { Out = ogui::Key::Up; return true; }
    if (Key == EKeys::Down || Key == EKeys::Tab) { Out = ogui::Key::Down; return true; }
    return Key.IsGamepadKey() && FindKey(Key, Out);
}
}  // namespace OpenGridUiPaint

// ---------------------------------------------------------------------------------------------------- fonts

namespace OpenGridUiFonts
{
FSlateFontInfo Make(ogui::Font Font, float Size)
{
    static FString Files[static_cast<int32>(ogui::Font::Count)];
    const int32 Index = static_cast<int32>(Font);
    if (Files[Index].IsEmpty()) Files[Index] = FPaths::ProjectContentDir() / TEXT("UI/Fonts") / FString(UTF8_TO_TCHAR(ogui::FontFiles[Index]));
    return FSlateFontInfo(Files[Index], Size * OpenGridUiPaint::PointsPerPixel);
}

float Width(ogui::Font Font, float Size, const std::string& Text)
{
    if (!FSlateApplication::IsInitialized() || Text.empty()) return 0.0f;
    return static_cast<float>(OpenGridUiPaint::Measure()->Measure(OpenGridUiPaint::Text(Text), Make(Font, Size), 1.0f).X);
}

float Ascent(ogui::Font Font, float Size)
{
    static TMap<int32, float> Known;            // by font and size in quarters of a unit: few different ones exist
    const int32 Key = static_cast<int32>(Font) * 100000 + FMath::RoundToInt(Size * 4.0f);
    if (const float* Found = Known.Find(Key)) return *Found;
    const FSlateFontInfo Info = Make(Font, Size);
    const TSharedRef<FSlateFontMeasure> Service = OpenGridUiPaint::Measure();
    // GetBaseline is the distance from the bottom of a line to its baseline, below zero
    const float Value = static_cast<float>(Service->GetMaxCharacterHeight(Info, 1.0f)) + static_cast<float>(Service->GetBaseline(Info, 1.0f));
    Known.Add(Key, Value);
    return Value;
}
}  // namespace OpenGridUiFonts

// ---------------------------------------------------------------------------------------------------- widget

void SOpenGridMenu::Construct(const FArguments& InArgs, UOpenGridMenuSubsystem* InMenu)
{
    Menu = InMenu;
    White.DrawAs = ESlateBrushDrawType::Image;
    SetCanTick(true);
    ForceVolatile(true);                                // every frame is drawn anew
    SetClipping(EWidgetClipping::ClipToBounds);         // the pictures are larger than the window
}

FVector2D SOpenGridMenu::ComputeDesiredSize(float) const { return FVector2D(1280.0, 720.0); }

void SOpenGridMenu::Tick(const FGeometry& AllottedGeometry, const double InCurrentTime, const float)
{
    if (UOpenGridMenuSubsystem* M = Menu.Get())
    {
        const FVector2f Size(AllottedGeometry.GetLocalSize());
        M->BuildFrame(InCurrentTime, Size.X, Size.Y);
    }
}

int32 SOpenGridMenu::OnPaint(const FPaintArgs&, const FGeometry& AllottedGeometry, const FSlateRect&, FSlateWindowElementList& OutDrawElements,
                             int32 LayerId, const FWidgetStyle&, bool) const
{
    UOpenGridMenuSubsystem* M = Menu.Get();
    if (!M || !M->GetUi() || !M->GetFrame()) return LayerId;
    using namespace OpenGridUiPaint;
    const float S = M->GetUi()->scale();
    const FVector2f Window(AllottedGeometry.GetLocalSize());
    const bool bTurn = TurnGradients.GetValueOnGameThread() != 0;
    const auto Place = [&AllottedGeometry](float X, float Y, float W, float H, float Scale)
    {
        return AllottedGeometry.ToPaintGeometry(FVector2f(W, H), FSlateLayoutTransform(Scale, FVector2f(X, Y)));
    };

    for (const ogui::DrawCmd& C : *M->GetFrame())
    {
        ++LayerId;                                      // the list is in drawing order, and one layer may be drawn in any order
        switch (C.op)
        {
        case ogui::DrawCmd::Op::Box:
            FSlateDrawElement::MakeBox(OutDrawElements, LayerId, Place(C.x * S, C.y * S, C.w * S, C.h * S, 1.0f), &White, ESlateDrawEffect::None, Linear(C.color));
            break;
        case ogui::DrawCmd::Op::Gradient:
        {
            TArray<FSlateGradientStop> Stops;
            Stops.Add(FSlateGradientStop(FVector2f(0.0f, 0.0f), Linear(C.color)));
            Stops.Add(FSlateGradientStop(FVector2f(C.w * S, C.h * S), Linear(C.color2)));
            FSlateDrawElement::MakeGradient(OutDrawElements, LayerId, Place(C.x * S, C.y * S, C.w * S, C.h * S, 1.0f), MoveTemp(Stops),
                                            C.vertical != bTurn ? Orient_Horizontal : Orient_Vertical, ESlateDrawEffect::None);
            break;
        }
        case ogui::DrawCmd::Op::Text:
            // laid out in design units and scaled by the geometry, so that it is exactly as wide as it was measured
            FSlateDrawElement::MakeText(OutDrawElements, LayerId, Place(C.x * S, (C.y - OpenGridUiFonts::Ascent(C.font, C.size)) * S, C.w + 2.0f, C.size * 1.5f, S),
                                        Text(C.text), OpenGridUiFonts::Make(C.font, C.size), ESlateDrawEffect::None, Linear(C.color));
            break;
        case ogui::DrawCmd::Op::Lines:
        {
            TArray<FVector2f> Points;
            Points.Reserve(static_cast<int32>(C.points.size() / 2));
            for (std::size_t i = 0; i + 1 < C.points.size(); i += 2) Points.Add(FVector2f(C.points[i] * S, C.points[i + 1] * S));
            if (Points.Num() > 1) FSlateDrawElement::MakeLines(OutDrawElements, LayerId, Place(0.0f, 0.0f, Window.X, Window.Y, 1.0f), MoveTemp(Points), ESlateDrawEffect::None, Linear(C.color), true, FMath::Max(1.0f, C.size * S));
            break;
        }
        case ogui::DrawCmd::Op::Picture:
            if (const FSlateBrush* Brush = M->FindPicture(C.text))
            {
                // fills the window and keeps its shape; what stands over is cut off
                const FVector2f Own(Brush->GetImageSize());
                const float Fill = Own.X > 0.0f && Own.Y > 0.0f ? FMath::Max(Window.X / Own.X, Window.Y / Own.Y) : 1.0f;
                const FVector2f Size(Own.X * Fill, Own.Y * Fill);
                FSlateDrawElement::MakeBox(OutDrawElements, LayerId, Place((Window.X - Size.X) * 0.5f, (Window.Y - Size.Y) * 0.5f, Size.X, Size.Y, 1.0f), Brush, ESlateDrawEffect::None, FLinearColor(1.0f, 1.0f, 1.0f, C.color.a));
            }
            break;
        }
    }
    return LayerId;
}

// ---------------------------------------------------------------------------------------------------- input

FReply SOpenGridMenu::OnKeyDown(const FGeometry&, const FKeyEvent& InKeyEvent)
{
    UOpenGridMenuSubsystem* M = Menu.Get();
    if (!M || !M->GetUi() || !M->GetUi()->visible()) return FReply::Unhandled();
    ogui::Ui& Ui = *M->GetUi();
    const FKey Key = InKeyEvent.GetKey();
    const ogui::Device Device = Key.IsGamepadKey() ? ogui::Device::Gamepad : ogui::Device::Keyboard;
    if (Ui.typing() && Key == EKeys::V && (InKeyEvent.IsControlDown() || InKeyEvent.IsCommandDown()))
    {
        Ui.press(ogui::Key::Paste, Device);
        return FReply::Handled();
    }
    if (InKeyEvent.IsAltDown()) return FReply::Unhandled();     // Alt+Enter and Alt+F4 belong to the window
    ogui::Key Pressed;
    if (Ui.typing() ? !OpenGridUiPaint::FindKeyWhileTyping(Key, Pressed) : !OpenGridUiPaint::FindKey(Key, Pressed)) return FReply::Unhandled();
    // a key that is held moves on through a list, but it must not confirm or leave twice
    const bool bMayRepeat = Pressed == ogui::Key::Up || Pressed == ogui::Key::Down || Pressed == ogui::Key::Left || Pressed == ogui::Key::Right || Pressed == ogui::Key::Erase;
    if (!InKeyEvent.IsRepeat() || bMayRepeat) Ui.press(Pressed, Device);
    return FReply::Handled();
}

FReply SOpenGridMenu::OnKeyChar(const FGeometry&, const FCharacterEvent& InCharacterEvent)
{
    UOpenGridMenuSubsystem* M = Menu.Get();
    if (!M || !M->GetUi() || !M->GetUi()->typing() || InCharacterEvent.IsControlDown()) return FReply::Unhandled();
    M->GetUi()->type(static_cast<char32_t>(InCharacterEvent.GetCharacter()));
    return FReply::Handled();
}

void SOpenGridMenu::PointAt(const FGeometry& MyGeometry, const FPointerEvent& MouseEvent, bool bMoved) const
{
    const FVector2f At(MyGeometry.AbsoluteToLocal(MouseEvent.GetScreenSpacePosition()));
    if (UOpenGridMenuSubsystem* M = Menu.Get())
    {
        if (M->GetUi()) M->GetUi()->pointer(At.X, At.Y, bMoved);
    }
}

FReply SOpenGridMenu::OnMouseMove(const FGeometry& MyGeometry, const FPointerEvent& MouseEvent)
{
    if (!MouseEvent.GetCursorDelta().IsNearlyZero()) PointAt(MyGeometry, MouseEvent, true);     // Slate also sends moves without a movement
    return FReply::Handled();
}

FReply SOpenGridMenu::OnMouseButtonDown(const FGeometry& MyGeometry, const FPointerEvent& MouseEvent)
{
    UOpenGridMenuSubsystem* M = Menu.Get();
    if (!M || !M->GetUi() || !M->GetUi()->visible()) return FReply::Unhandled();
    PointAt(MyGeometry, MouseEvent, true);
    if (MouseEvent.GetEffectingButton() == EKeys::LeftMouseButton) M->GetUi()->click();
    else if (MouseEvent.GetEffectingButton() == EKeys::RightMouseButton) M->GetUi()->press(ogui::Key::Back, ogui::Device::Keyboard);
    return FReply::Handled().SetUserFocus(SharedThis(this), EFocusCause::Mouse);
}

FReply SOpenGridMenu::OnMouseButtonDoubleClick(const FGeometry& MyGeometry, const FPointerEvent& MouseEvent)
{
    return OnMouseButtonDown(MyGeometry, MouseEvent);           // two quick clicks are two clicks
}

FReply SOpenGridMenu::OnMouseWheel(const FGeometry&, const FPointerEvent& MouseEvent)
{
    UOpenGridMenuSubsystem* M = Menu.Get();
    if (!M || !M->GetUi() || !M->GetUi()->visible()) return FReply::Unhandled();
    M->GetUi()->wheel(MouseEvent.GetWheelDelta());
    return FReply::Handled();
}
