import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl px-6 py-20 text-center">
      <h1 className="text-2xl font-bold">Page not found</h1>
      <p className="mt-2 text-text-2">That page does not exist in ViralCut.</p>
      <Link href="/" className="mt-6 inline-block font-semibold text-primary-text underline">
        Go to the dashboard
      </Link>
    </div>
  );
}
