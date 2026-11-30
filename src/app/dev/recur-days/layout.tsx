const THEME = `(function(){
  var root = document.documentElement;
  root.setAttribute("data-brand", "blue");
  root.setAttribute("data-tone", "dark");
  root.setAttribute("data-theme-lock", "1");
})();`;

/** Locks NoteGoat Blue dark for this fixture. Does not write storage. */
export default function RecurDaysPreviewLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: THEME }} />
      {children}
    </>
  );
}
