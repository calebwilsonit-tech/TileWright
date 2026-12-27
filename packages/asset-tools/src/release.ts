/**
 * The one Blender the engine manages: an official portable build, pinned by version and SHA-256. The hash is checked whichever
 * server the file came from, so a mirror cannot substitute anything. Values are from blender-5.2.6.sha256, identical on four
 * official mirrors. To move to a new release, change the version and both hashes together.
 */

export const BLENDER_VERSION = '5.2.6';

export interface BlenderArchive {
  file: string;
  sha256: string;
  /** The program, relative to the folder the archive was unpacked into. */
  executable: string;
}

export const BLENDER_ARCHIVES: Record<'linux' | 'win32', BlenderArchive> = {
  linux: {
    file: `blender-${BLENDER_VERSION}-linux-x64.tar.xz`,
    sha256: 'cb46b4a3f2cb033e4a1813d024ca5b184bd8738194e5aca8e6d313cd8a4cde4e',
    executable: `blender-${BLENDER_VERSION}-linux-x64/blender`,
  },
  win32: {
    file: `blender-${BLENDER_VERSION}-windows-x64.zip`,
    sha256: '005457c5228eb777adadc3587a8d8eef864cac730b92001f6cffd1918c1f033e',
    executable: `blender-${BLENDER_VERSION}-windows-x64/blender.exe`,
  },
};

/**
 * download.blender.org first. It sometimes answers programs with a browser challenge (HTTP 403), which this tool does not try to
 * get round; Blender's official mirrors serve the same files.
 */
export const BLENDER_SOURCES = [
  'https://download.blender.org/release',
  'https://mirrors.ocf.berkeley.edu/blender/release',
  'https://mirror.clarkson.edu/blender/release',
  'https://ftp.nluug.nl/pub/graphics/blender/release',
  'https://mirrors.dotsrc.org/blender/release',
];

export const releaseFolder = (): string => `Blender${BLENDER_VERSION.split('.').slice(0, 2).join('.')}`;
