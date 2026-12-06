import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PAGE_SIZE_OPTIONS } from "@/lib/admin/page-size";

interface AdminPaginationProps {
  page: number;
  totalPages: number;
  total: number;
  itemLabel?: string;
  onPageChange: (page: number) => void;
  /** Current rows per page. With onPageSizeChange, shows the "Rows" dropdown. */
  pageSize?: number;
  onPageSizeChange?: (pageSize: number) => void;
}

export function AdminPagination({
  page,
  totalPages,
  total,
  itemLabel = "results",
  onPageChange,
  pageSize,
  onPageSizeChange,
}: AdminPaginationProps) {
  const showPageSize = Boolean(onPageSizeChange && pageSize) && total > PAGE_SIZE_OPTIONS[0];
  if (totalPages <= 1 && !showPageSize) return null;

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-sm text-muted-foreground">
          Page {page} of {Math.max(1, totalPages)} &middot; {total} {itemLabel}
        </p>
        {showPageSize && (
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Rows</span>
            <Select
              value={String(pageSize)}
              onValueChange={(value) => {
                const next = Number(value);
                if (next && next !== pageSize) onPageSizeChange?.(next);
              }}
            >
              <SelectTrigger size="sm" className="w-[76px]" aria-label="Rows per page">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAGE_SIZE_OPTIONS.map((option) => (
                  <SelectItem key={option} value={String(option)}>
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
      {totalPages > 1 && (
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            className="flex-1 sm:flex-initial"
            disabled={page <= 1}
            onClick={() => onPageChange(Math.max(1, page - 1))}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="flex-1 sm:flex-initial"
            disabled={page >= totalPages}
            onClick={() => onPageChange(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
