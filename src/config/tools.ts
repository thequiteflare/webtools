import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { TOOL_METADATA } from './toolsMeta';
import type { CategoryInfo, ToolCategory, ToolDefinition } from '../types/tool';

export function toolBelongsToCategory(tool: ToolDefinition, category: ToolCategory): boolean {
  return tool.category === category || Boolean(tool.secondaryCategories?.includes(category));
}

export const CATEGORIES: CategoryInfo[] = [
  {
    id: 'pdf',
    name: 'PDF Utilities',
    description: 'Merge, split, compress, organize, sign, and convert PDF documents in your browser.',
    iconName: 'FileText',
  },
  {
    id: 'image',
    name: 'Image Utilities',
    description: 'Resize, crop, and convert image formats with zero quality loss or privacy risks.',
    iconName: 'Image',
  },
  {
    id: 'privacy',
    name: 'Privacy & Security',
    description: 'Strip hidden metadata and encrypt files locally with zero server uploads.',
    iconName: 'ShieldCheck',
  },
  {
    id: 'dev',
    name: 'Developer Utilities',
    description: 'JSON, YAML, TypeScript generators, encoders, and code utilities.',
    iconName: 'Code2',
  },
  {
    id: 'generator',
    name: 'QR & Generators',
    description: 'Generate, customize, and decode QR codes and identifiers.',
    iconName: 'QrCode',
  },
];

const TOOL_COMPONENTS: Record<string, LazyExoticComponent<ComponentType>> = {
  'pdf-merge': lazy(() => import('../tools/pdf/MergePdf')),
  'pdf-organize': lazy(() => import('../tools/pdf/OrganizePdf')),
  'pdf-image-to-pdf': lazy(() => import('../tools/pdf/ImageToPdf')),
  'pdf-sign': lazy(() => import('../tools/pdf/SignPdf')),
  'pdf-compress': lazy(() => import('../tools/pdf/CompressPdf')),
  'pdf-mask': lazy(() => import('../tools/pdf/MaskPdf')),
  'pdf-password-protect': lazy(() => import('../tools/pdf/ProtectPdfOffice')),
  'image-resize': lazy(() => import('../tools/image/ResizeImage')),
  'image-convert': lazy(() => import('../tools/image/ConvertImage')),
  'dev-json-yaml': lazy(() => import('../tools/dev/JsonYaml')),
  'dev-json-to-ts': lazy(() => import('../tools/dev/JsonToTs')),
  'dev-base64': lazy(() => import('../tools/dev/Base64Codec')),
  'file-metadata-remover': lazy(() => import('../tools/dev/MetadataRemover')),
  'file-encryptor': lazy(() => import('../tools/dev/FileEncryptor')),
  'gen-qrcode': lazy(() => import('../tools/generator/QrGenerator')),
  'gen-qr-decode': lazy(() => import('../tools/generator/QrDecoder')),
};

export const TOOLS: ToolDefinition[] = TOOL_METADATA.map((meta) => ({
  ...meta,
  component: TOOL_COMPONENTS[meta.id],
}));
