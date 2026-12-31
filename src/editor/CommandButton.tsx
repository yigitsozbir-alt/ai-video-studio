import { useShallow } from 'zustand/shallow';
import { IconButton } from '@/ui/Button';
import { cx } from '@/ui/cx';
import { commands, contextOf, runCommand, type Command, type CommandId } from './commands';
import { useEditor, useEditorState, usePlayback } from './context';

/** Whether a command can run and is switched on, kept current while the playhead moves. */
function useCommandState(id: CommandId): { isEnabled: boolean; isOn: boolean | undefined } {
  const editor = useEditor();
  const command: Command = commands[id];
  const read = () => {
    const context = contextOf(editor);
    return { isEnabled: command.isEnabled?.(context) ?? true, isOn: command.isOn?.(context) };
  };
  useEditorState(useShallow(read));
  return usePlayback(useShallow(read));
}

export function CommandButton({ id, className }: { id: CommandId; className?: string }) {
  const editor = useEditor();
  const command: Command = commands[id];
  const { isEnabled, isOn } = useCommandState(id);
  return (
    <IconButton
      icon={command.icon}
      label={command.label}
      shortcut={command.keys}
      pressed={isOn}
      disabled={!isEnabled}
      className={className}
      onClick={() => runCommand(editor, id)}
    />
  );
}

/** Icon above a short label, for the toolbar on phones. */
export function CommandTile({ id, onRun }: { id: CommandId; onRun?: () => void }) {
  const editor = useEditor();
  const command: Command = commands[id];
  const { isEnabled } = useCommandState(id);
  return (
    <Tile
      icon={command.icon}
      label={command.shortLabel ?? command.label}
      name={command.label}
      disabled={!isEnabled}
      onClick={() => {
        runCommand(editor, id);
        onRun?.();
      }}
    />
  );
}

interface TileProps {
  icon: Command['icon'];
  label: string;
  name?: string;
  isActive?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export function Tile({ icon: Icon, label, name, isActive, disabled, onClick }: TileProps) {
  return (
    <button
      type="button"
      aria-label={name}
      aria-pressed={isActive}
      disabled={disabled}
      onClick={onClick}
      className={cx(
        'flex h-14 min-w-16 shrink-0 flex-col items-center justify-center gap-1 rounded-lg px-1.5 text-xs transition-colors',
        'active:bg-raised disabled:opacity-35',
        isActive ? 'text-mark' : 'text-soft',
      )}
    >
      <Icon size={20} strokeWidth={1.75} aria-hidden />
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}
