const THEME = `(function(){
  var root = document.documentElement;
  root.setAttribute("data-brand", "blue");
  root.setAttribute("data-tone", "dark");
  root.setAttribute("data-theme-lock", "1");
})();`;

/** Locks NoteGoat Blue dark for fixture screenshots. Does not write storage. */
export default function CashDesignPreviewLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: THEME }} />
      {children}
    </>
  );
}
