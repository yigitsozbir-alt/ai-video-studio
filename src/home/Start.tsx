'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, detailOf, messageOf } from '@/client/api';
import { keepDraft, readDraft } from '@/client/drafts';
import { ACCEPT_ALL, pickFiles } from '@/client/files';
import type { Brief, EditError } from '@/core/edit';
import { UNNAMED } from '@/core/project';
import { DriveDialog } from '@/drive/DriveDialog';
import { Composer, WISH_EXAMPLES, WISH_PLACEHOLDER } from '@/film/Composer';
import { EmptyTray } from '@/film/FootageTray';
import { NO_WISH, productionOf, type Production } from '@/film/production';
import { useFileDrop } from '@/film/useFileDrop';
import { WishForm } from '@/film/WishForm';

/** Under this name the wish is remembered until there is a project for it. */
const HOME = 'home';

/** The way into the app: the first footage makes a project, where everything else happens. */
export function Start() {
  const router = useRouter();
  const [wish, setWish] = useState<Brief>(NO_WISH);
  const [problem, setProblem] = useState<EditError | null>(null);
  const [failure, setFailure] = useState<EditError | null>(null);
  const [isOpening, setIsOpening] = useState(false);
  const [driveLinks, setDriveLinks] = useState<string | null>(null);
  /** The project that files from Google Drive went into. */
  const imported = useRef<string | null>(null);

  useEffect(() => {
    // Read after the first drawing, which has to look like that of the server.
    void Promise.resolve().then(() => setWish((current) => (current === NO_WISH ? (readDraft(HOME) ?? NO_WISH) : current)));
    // If this fails, whoever asks for a film will hear about it.
    api.claudeProblem().then(setProblem, () => {});
  }, []);

  const change = (part: Partial<Brief>) => {
    const next = { ...wish, ...part };
    setWish(next);
    setFailure(null);
    keepDraft(HOME, next);
  };

  /** Makes a project that takes over the wish. */
  const createProduction = async (): Promise<Production> => {
    const project = await api.createProject(UNNAMED);
    const production = productionOf(project.id);
    production.write(wish);
    return production;
  };
  const goTo = (projectId: string) => {
    keepDraft(HOME, NO_WISH);
    router.push(`/projects/${projectId}`);
  };

  /** With `isReady` the film is made as soon as the files have arrived. */
  const begin = async (files: File[], isReady = false) => {
    if (files.length === 0 || isOpening) return;
    setIsOpening(true);
    setFailure(null);
    try {
      const production = await createProduction();
      production.library.add(files);
      if (isReady) void production.start(false);
      goTo(production.projectId);
    } catch (error) {
      setFailure({ message: messageOf(error), detail: detailOf(error) });
      setIsOpening(false);
    }
  };
  const isDropping = useFileDrop((files) => void begin(files));

  return (
    <>
      <Composer
        isDropping={isDropping}
        footage={<EmptyTray onFiles={(files) => void begin(files)} onOpenDrive={() => setDriveLinks('')} isBusy={isOpening} />}
        wish={
          <WishForm
            {...{ wish, problem, failure }}
            hasOptions
            isBusy={isOpening}
            label="Nasıl bir video istiyorsunuz?"
            placeholder={WISH_PLACEHOLDER}
            examples={WISH_EXAMPLES}
            submit="Videoyu hazırla"
            onChange={change}
            onDriveLinks={setDriveLinks}
            onSubmit={() => void pickFiles(ACCEPT_ALL).then((files) => begin(files, true))}
          />
        }
      />
      {driveLinks !== null && (
        <DriveDialog
          links={driveLinks}
          onImport={async (items) => {
            const { projectId, library } = await createProduction();
            try {
              const result = await library.importFromDrive(items);
              if (result.assets.length > 0) imported.current = projectId;
              return result;
            } finally {
              // Nothing arrived, so there is nothing to go on with.
              if (imported.current !== projectId) void api.deleteProject(projectId).catch(() => {});
            }
          }}
          onClose={() => {
            setDriveLinks(null);
            if (imported.current) goTo(imported.current);
          }}
        />
      )}
    </>
  );
}
