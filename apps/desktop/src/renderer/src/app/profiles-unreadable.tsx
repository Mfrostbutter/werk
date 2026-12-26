import {Logo} from '@/components/logo';

/** Shown in place of the app while the managed profiles file is there and can't be used. */
export function ProfilesUnreadable({
  file,
  reason,
}: {
  file: string;
  reason: string;
}) {
  return (
    <div
      role="alert"
      className="flex h-full flex-col items-center justify-center gap-5 px-6 text-center select-none [-webkit-app-region:drag]"
    >
      <Logo size={56} />
      <div className="flex max-w-md flex-col items-center gap-3 [-webkit-app-region:no-drag]">
        <p className="type-small text-ink">
          Profiles could not be read. Ask your administrator.
        </p>
        <p className="type-caption break-words text-muted-ink select-text">
          {file}
        </p>
        <p className="type-caption break-words text-muted-ink select-text">
          {reason}
        </p>
      </div>
    </div>
  );
}
