import { ChevronDown, type LucideIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import {
  Button,
  type ButtonSize,
  type ButtonVariant,
} from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import {
  type FilterGroup,
  getAllValuesFromGroups,
  toggleValue,
} from '@/utils/filtering/multiSelectFilter'

export const TableMultiSelectFilter = ({
  label,
  groups,
  selectedValues,
  onChange,
  variant = 'outline',
  size,
  icon: Icon,
  hideValue = false,
}: {
  label: string
  groups: FilterGroup[]
  selectedValues: string[]
  onChange: (values: string[]) => void
  variant?: ButtonVariant
  size?: ButtonSize
  /** Optional leading icon, rendered before the label (compact filter-chip style). */
  icon?: LucideIcon
  /** Hide the inline `: All` text and trailing chevron, leaving an icon + label chip. */
  hideValue?: boolean
}) => {
  const [open, setOpen] = useState(false)

  const allValues = getAllValuesFromGroups(groups)
  const selectedCount = selectedValues.length

  const handleToggle = (value: string) => {
    onChange(toggleValue(selectedValues, value))
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant={variant}
          size={size}
          className={`flex items-center focus-visible:outline-none ${hideValue ? 'gap-1' : 'gap-2'}`}
        >
          {Icon && <Icon className="size-4" />}
          {hideValue ? (
            <>
              {label}
              {/* Keep the count as the only active-filter cue once `: All` is hidden. */}
              {selectedCount > 0 && selectedCount < allValues.length && (
                <Badge className="ml-1">{selectedCount}</Badge>
              )}
            </>
          ) : (
            <>
              {label}:
              {selectedCount > 0 && selectedCount < allValues.length ? (
                <Badge className="ml-1">{selectedCount}</Badge>
              ) : (
                ' All'
              )}
              <ChevronDown className="h-4 w-4" />
            </>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80">
        <div className="p-4">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h3 className="font-semibold text-base">
                Filter by {label.toLowerCase()}
              </h3>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onChange([])}
                className="h-auto px-2 py-1 text-muted-foreground text-small"
              >
                Reset
              </Button>
            </div>
            <Button variant="ghost" size="icon" onClick={() => setOpen(false)}>
              <XIcon className="h-4 w-4 font-bold" />
            </Button>
          </div>

          {groups.map((group) => {
            const groupValues = group.options.map((opt) => opt.value)
            const hasAnySelected = groupValues.some((v) =>
              selectedValues.includes(v),
            )
            return (
              <div key={group.title} className="mb-6 last:mb-0">
                <div className="mb-3 flex items-center justify-between">
                  <h4 className="font-semibold text-base">{group.title}</h4>
                  {hasAnySelected && (
                    <Button
                      variant="link"
                      size="sm"
                      onClick={() => {
                        // Deselect all in this group
                        onChange(
                          selectedValues.filter(
                            (v) => !groupValues.includes(v),
                          ),
                        )
                      }}
                      className="h-auto p-0 text-muted-foreground text-small"
                    >
                      Deselect all
                    </Button>
                  )}
                </div>
                <div className="space-y-2">
                  {group.options.map((option) => {
                    const isSelected = selectedValues.includes(option.value)
                    return (
                      <div
                        key={option.value}
                        className="flex items-center gap-3 rounded p-2 hover:bg-muted"
                      >
                        <Checkbox
                          id={`filter-${option.value}`}
                          checked={isSelected}
                          onCheckedChange={() => handleToggle(option.value)}
                        />
                        <Label
                          htmlFor={`filter-${option.value}`}
                          className="flex-1 cursor-pointer text-foreground"
                        >
                          {option.label}
                        </Label>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
