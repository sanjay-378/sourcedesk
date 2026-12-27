import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import * as SelectPrimitive from '@radix-ui/react-select';
import * as AlertDialog from '@radix-ui/react-alert-dialog';
import {Check, ChevronDown, Minus} from 'lucide-react';

type CheckboxProps = CheckboxPrimitive.CheckboxProps;
export function Checkbox(props: CheckboxProps) {
  return <CheckboxPrimitive.Root {...props} className="checkbox">
    <CheckboxPrimitive.Indicator>{props.checked === 'indeterminate' ? <Minus size={12}/> : <Check size={12}/>}</CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>;
}

type SelectProps = {
  label: string;
  value: string;
  options: {value: string; label: string}[];
  onValueChange: (value: string) => void;
  disabled?: boolean;
};
export function Select({label, value, options, onValueChange, disabled}: SelectProps) {
  return <SelectPrimitive.Root value={value} onValueChange={onValueChange} disabled={disabled}>
    <SelectPrimitive.Trigger className="select-trigger" aria-label={label}>
      <SelectPrimitive.Value/><SelectPrimitive.Icon asChild><ChevronDown size={15}/></SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
    <SelectPrimitive.Portal><SelectPrimitive.Content className="select-content" position="popper" sideOffset={7}>
      <SelectPrimitive.Viewport>{options.map(option => <SelectPrimitive.Item className="select-item" key={option.value} value={option.value}>
        <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
        <SelectPrimitive.ItemIndicator><Check size={14}/></SelectPrimitive.ItemIndicator>
      </SelectPrimitive.Item>)}</SelectPrimitive.Viewport>
    </SelectPrimitive.Content></SelectPrimitive.Portal>
  </SelectPrimitive.Root>;
}

export function RemoveDialog({name, close, confirm, restoreFocus}: {name?: string; close: () => void; confirm: () => void; restoreFocus: () => void}) {
  return <AlertDialog.Root open={!!name} onOpenChange={open => {if (!open) close();}}>
    <AlertDialog.Portal>
      <AlertDialog.Overlay className="dialog-overlay"/>
      <AlertDialog.Content className="remove-dialog" onCloseAutoFocus={event => {event.preventDefault();restoreFocus();}}>
        <AlertDialog.Title>Remove this file from your library?</AlertDialog.Title>
        <AlertDialog.Description>{name}</AlertDialog.Description>
        <div className="dialog-actions">
          <AlertDialog.Cancel className="quiet-button">Cancel</AlertDialog.Cancel>
          <AlertDialog.Action className="danger-button" onClick={confirm}>Remove</AlertDialog.Action>
        </div>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>;
}
