import CategoriesPage from '@/routes/categories/CategoriesPage'

/**
 * `/rules` renders the unified "Categorías y reglas" experience so bookmarks
 * and legacy links continue working seamlessly without modifying router paths.
 */
export default function RulesPage() {
  return <CategoriesPage />
}
