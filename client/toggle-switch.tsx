import type { PluginHostProps } from "@getpaseo/plugin/client";
import { Platform, Pressable, View } from "react-native";

export interface ToggleSwitchProps {
  value: boolean;
  onValueChange(next: boolean): void;
  disabled?: boolean;
  accessibilityLabel: string;
  theme: PluginHostProps["theme"];
}

function parseHexRgb(color: string): [number, number, number] | null {
  const hex = color.trim();
  if (!hex.startsWith("#")) return null;
  const raw = hex.slice(1);
  if (raw.length === 3) {
    const r = Number.parseInt(raw[0]! + raw[0]!, 16);
    const g = Number.parseInt(raw[1]! + raw[1]!, 16);
    const b = Number.parseInt(raw[2]! + raw[2]!, 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  if (raw.length === 6) {
    const r = Number.parseInt(raw.slice(0, 2), 16);
    const g = Number.parseInt(raw.slice(2, 4), 16);
    const b = Number.parseInt(raw.slice(4, 6), 16);
    return Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b) ? null : [r, g, b];
  }
  return null;
}

/** Matches Paseo's native Switch off-track token (`colors.surface3`), derived when absent from PluginTheme. */
function resolveTrackOffColor(colors: PluginHostProps["theme"]["colors"]): string {
  const hostSurface3 = (colors as Record<string, string | undefined>).surface3;
  if (typeof hostSurface3 === "string" && hostSurface3.length > 0) {
    return hostSurface3;
  }
  const base = parseHexRgb(colors.surface2);
  const fg = parseHexRgb(colors.foreground);
  if (!base || !fg) {
    return colors.surface2;
  }
  const luminance = (0.2126 * base[0] + 0.7152 * base[1] + 0.0722 * base[2]) / 255;
  const mix = luminance < 0.5 ? 0.12 : 0.08;
  const r = Math.round(base[0] + (fg[0] - base[0]) * mix);
  const g = Math.round(base[1] + (fg[1] - base[1]) * mix);
  const b = Math.round(base[2] + (fg[2] - base[2]) * mix);
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

export function ToggleSwitch({
  value,
  onValueChange,
  disabled = false,
  accessibilityLabel,
  theme,
}: ToggleSwitchProps) {
  const { colors } = theme;
  const isTouch = Platform.OS !== "web";
  // Matches Paseo's switchGeometryForLayout: pointer 34x20 (16px thumb), touch 44x26 (22px thumb).
  const trackWidth = isTouch ? 44 : 34;
  const trackHeight = isTouch ? 26 : 20;
  const thumbSize = isTouch ? 22 : 16;
  const trackPadding = (trackHeight - thumbSize) / 2;
  const trackOffColor = resolveTrackOffColor(colors);

  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={() => onValueChange(!value)}
      style={({ pressed }) => ({
        width: trackWidth,
        height: trackHeight,
        borderRadius: trackHeight / 2,
        padding: trackPadding,
        justifyContent: "center",
        alignItems: value ? "flex-end" : "flex-start",
        backgroundColor: value ? colors.accent : trackOffColor,
        opacity: disabled ? 0.5 : pressed ? 0.88 : 1,
      })}
    >
      <View
        style={{
          width: thumbSize,
          height: thumbSize,
          borderRadius: thumbSize / 2,
          backgroundColor: value ? colors.accentForeground : "#ffffff",
          shadowColor: "rgba(0, 0, 0, 0.25)",
          shadowOffset: { width: 0, height: 1 },
          shadowRadius: 2,
          shadowOpacity: 1,
          elevation: 2,
        }}
      />
    </Pressable>
  );
}
