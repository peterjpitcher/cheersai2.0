export default function LinkPageNotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-2xl font-semibold">This page is not available</h1>
      <p className="max-w-sm text-base">
        The venue may have moved it or switched it off. Try their profile or website for the latest link.
      </p>
    </main>
  );
}
