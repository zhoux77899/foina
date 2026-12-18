import {
  Add01Icon,
  AlertCircleIcon,
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowUp02Icon,
  ArtificialIntelligence02Icon,
  BubbleChatIcon,
  Cancel01Icon,
  Copy01Icon,
  FolderClosedIcon,
  FolderOpenIcon,
  InformationCircleIcon,
  Layout01Icon,
  Settings02Icon,
  StopIcon,
  Sun03Icon,
  TranslationIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";

function Glyph({ icon, className }: { icon: IconSvgElement; className?: string }) {
  return (
    <HugeiconsIcon
      icon={icon}
      className={className ? `glyph ${className}` : "glyph"}
      strokeWidth={1.65}
      aria-hidden="true"
    />
  );
}

type IconProps = { className?: string };

export function AddGlyph(props: IconProps) {
  return <Glyph icon={Add01Icon} {...props} />;
}

export function BackGlyph(props: IconProps) {
  return <Glyph icon={ArrowLeft01Icon} {...props} />;
}

export function AlertGlyph() {
  return <Glyph icon={AlertCircleIcon} />;
}

export function DismissGlyph() {
  return <Glyph icon={Cancel01Icon} />;
}

export function DownGlyph(props: IconProps) {
  return <Glyph icon={ArrowDown01Icon} {...props} />;
}

export function SendGlyph(props: IconProps) {
  return <Glyph icon={ArrowUp02Icon} {...props} />;
}

export function StopGlyph(props: IconProps) {
  return <Glyph icon={StopIcon} {...props} />;
}

export function ChatGlyph() {
  return <Glyph icon={BubbleChatIcon} />;
}

export function InfoGlyph() {
  return <Glyph icon={InformationCircleIcon} />;
}

export function CopyGlyph() {
  return <Glyph icon={Copy01Icon} />;
}

export function EditorGlyph() {
  return <Glyph icon={Layout01Icon} />;
}

export function FolderGlyph({ open }: { open: boolean }) {
  return <Glyph icon={open ? FolderOpenIcon : FolderClosedIcon} />;
}

export function SettingsGlyph() {
  return <Glyph icon={Settings02Icon} />;
}

export function ModelProvidersGlyph() {
  return <Glyph icon={ArtificialIntelligence02Icon} />;
}

export function ThemeGlyph() {
  return <Glyph icon={Sun03Icon} />;
}

export function LanguageGlyph() {
  return <Glyph icon={TranslationIcon} />;
}
