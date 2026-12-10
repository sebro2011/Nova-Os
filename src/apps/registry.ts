import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import {
  Activity, Calculator, CalendarDays, CircleHelp, FileText, FileType2, Folder, Globe2, LayoutGrid,
  LayoutTemplate, NotebookPen, PlayCircle, Presentation, Settings2, Sheet, SquareTerminal, type LucideIcon,
} from 'lucide-react';
import type { AppId } from '../types';

export interface AppDefinition {
  id: AppId;
  title: string;
  description: string;
  category: 'Productivity' | 'System' | 'Media' | 'Internet';
  icon: LucideIcon;
  defaultWidth: number;
  defaultHeight: number;
  component: LazyExoticComponent<ComponentType>;
}

export const appRegistry: Record<AppId, AppDefinition> = {
  files: { id: 'files', title: 'Files', description: 'Virtual files and scoped personal disk folders on NOVA OS', category: 'System', icon: Folder, defaultWidth: 860, defaultHeight: 570, component: lazy(() => import('./FilesApp')) },
  browser: { id: 'browser', title: 'NOVA Browser', description: 'Navigate the web with sandbox-aware controls', category: 'Internet', icon: Globe2, defaultWidth: 960, defaultHeight: 620, component: lazy(() => import('./BrowserApp')) },
  terminal: { id: 'terminal', title: 'Terminal', description: 'A restricted NOVA command interpreter', category: 'System', icon: SquareTerminal, defaultWidth: 720, defaultHeight: 460, component: lazy(() => import('./TerminalApp')) },
  settings: { id: 'settings', title: 'Settings', description: 'Appearance, storage, data, and privacy', category: 'System', icon: Settings2, defaultWidth: 820, defaultHeight: 590, component: lazy(() => import('./SettingsApp')) },
  notes: { id: 'notes', title: 'Notes', description: 'Local notes with automatic saving', category: 'Productivity', icon: NotebookPen, defaultWidth: 820, defaultHeight: 550, component: lazy(() => import('./NotesApp')) },
  calculator: { id: 'calculator', title: 'Calculator', description: 'Safe, keyboard-friendly arithmetic', category: 'Productivity', icon: Calculator, defaultWidth: 380, defaultHeight: 570, component: lazy(() => import('./CalculatorApp')) },
  calendar: { id: 'calendar', title: 'Calendar', description: 'Plan events without an account', category: 'Productivity', icon: CalendarDays, defaultWidth: 900, defaultHeight: 600, component: lazy(() => import('./CalendarApp')) },
  media: { id: 'media', title: 'Media Player', description: 'Play your local audio and video files', category: 'Media', icon: PlayCircle, defaultWidth: 820, defaultHeight: 570, component: lazy(() => import('./MediaApp')) },
  'app-center': { id: 'app-center', title: 'App Center', description: 'NOVA apps, websites, and image-only native Linux apps', category: 'System', icon: LayoutGrid, defaultWidth: 800, defaultHeight: 570, component: lazy(() => import('./AppCenterApp')) },
  'task-manager': { id: 'task-manager', title: 'Task Manager', description: 'Real NOVA window states and controls', category: 'System', icon: Activity, defaultWidth: 760, defaultHeight: 540, component: lazy(() => import('./TaskManagerApp')) },
  help: { id: 'help', title: 'Help Center', description: 'Guides, shortcuts, and honest limitations', category: 'System', icon: CircleHelp, defaultWidth: 780, defaultHeight: 570, component: lazy(() => import('./HelpApp')) },
  office: { id: 'office', title: 'NOVA Office Hub', description: 'Create, find, and open your local Office documents', category: 'Productivity', icon: LayoutTemplate, defaultWidth: 1060, defaultHeight: 700, component: lazy(() => import('./office/hub/OfficeHubApp')) },
  writer: { id: 'writer', title: 'NOVA Writer', description: 'Structured local documents with Office compatibility', category: 'Productivity', icon: FileText, defaultWidth: 1120, defaultHeight: 720, component: lazy(() => import('./office/writer/WriterApp')) },
  sheets: { id: 'sheets', title: 'NOVA Sheets', description: 'Local workbooks with formulas, formatting, charts, and CSV', category: 'Productivity', icon: Sheet, defaultWidth: 1180, defaultHeight: 740, component: lazy(() => import('./office/sheets/SheetsApp')) },
  slides: { id: 'slides', title: 'NOVA Slides', description: 'Local presentations with layouts, objects, and PowerPoint export', category: 'Productivity', icon: Presentation, defaultWidth: 1180, defaultHeight: 740, component: lazy(() => import('./office/slides/SlidesApp')) },
  pdf: { id: 'pdf', title: 'NOVA PDF', description: 'Read, search, rotate, and download local PDF documents', category: 'Productivity', icon: FileType2, defaultWidth: 1100, defaultHeight: 740, component: lazy(() => import('./office/pdf/PdfApp')) },
};

export const appList = Object.values(appRegistry);
