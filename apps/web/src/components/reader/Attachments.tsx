import {
  FileArchiveIcon,
  FileIcon,
  FileImageIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
} from "lucide-react";

import { ICON } from "../ui/icons";

export function FileTypeIcon({ mimeType }: { readonly mimeType: string }) {
  const props = { ...ICON, className: "shrink-0 text-icon", "aria-hidden": true };
  if (mimeType.startsWith("image/")) return <FileImageIcon {...props} />;
  if (mimeType === "application/pdf" || mimeType.startsWith("text/")) {
    return <FileTextIcon {...props} />;
  }
  if (mimeType.includes("spreadsheet") || mimeType.includes("excel") || mimeType.includes("csv")) {
    return <FileSpreadsheetIcon {...props} />;
  }
  if (mimeType.includes("zip") || mimeType.includes("compressed")) {
    return <FileArchiveIcon {...props} />;
  }
  return <FileIcon {...props} />;
}
