// Apache-2.0: the one Slate widget of the menu. It passes keys, mouse and letters to ogui::Ui and paints the list that comes
// back (docs/ue5_ui.md). What is on a screen is in OpenGridUiScreens.cpp, colours and sizes are in OpenGridUiTokens.h.
#pragma once

#include "CoreMinimal.h"
#include "Fonts/SlateFontInfo.h"
#include "Styling/SlateBrush.h"
#include "UObject/WeakObjectPtr.h"
#include "Widgets/DeclarativeSyntaxSupport.h"
#include "Widgets/SLeafWidget.h"

#include "OpenGridUiCore.h"

class UOpenGridMenuSubsystem;

/** the .ttf files of Content/UI/Fonts as Slate fonts, and how wide a text is */
namespace OpenGridUiFonts
{
FSlateFontInfo Make(ogui::Font Font, float Size);
float Width(ogui::Font Font, float Size, const std::string& Text);
/** from the top of a text to its baseline */
float Ascent(ogui::Font Font, float Size);
}

class SOpenGridMenu : public SLeafWidget
{
public:
    SLATE_BEGIN_ARGS(SOpenGridMenu) {}
    SLATE_END_ARGS()

    void Construct(const FArguments& InArgs, UOpenGridMenuSubsystem* InMenu);

    virtual FVector2D ComputeDesiredSize(float LayoutScaleMultiplier) const override;
    virtual void Tick(const FGeometry& AllottedGeometry, const double InCurrentTime, const float InDeltaTime) override;
    virtual int32 OnPaint(const FPaintArgs& Args, const FGeometry& AllottedGeometry, const FSlateRect& MyCullingRect,
                          FSlateWindowElementList& OutDrawElements, int32 LayerId, const FWidgetStyle& InWidgetStyle,
                          bool bParentEnabled) const override;

    virtual bool SupportsKeyboardFocus() const override { return true; }
    virtual FReply OnKeyDown(const FGeometry& MyGeometry, const FKeyEvent& InKeyEvent) override;
    virtual FReply OnKeyChar(const FGeometry& MyGeometry, const FCharacterEvent& InCharacterEvent) override;
    virtual FReply OnMouseMove(const FGeometry& MyGeometry, const FPointerEvent& MouseEvent) override;
    virtual FReply OnMouseButtonDown(const FGeometry& MyGeometry, const FPointerEvent& MouseEvent) override;
    virtual FReply OnMouseButtonDoubleClick(const FGeometry& MyGeometry, const FPointerEvent& MouseEvent) override;
    virtual FReply OnMouseWheel(const FGeometry& MyGeometry, const FPointerEvent& MouseEvent) override;

private:
    void PointAt(const FGeometry& MyGeometry, const FPointerEvent& MouseEvent, bool bMoved) const;

    TWeakObjectPtr<UOpenGridMenuSubsystem> Menu;
    FSlateBrush White;                                  // no picture: a plain rectangle in the colour it is given
};
