from django.core.management.base import BaseCommand

from warehouse.seed import reset_demo_database, seed_if_empty


class Command(BaseCommand):
    help = "Seeds deterministic WARETRACE warehouses, topology, inventory, and SOP knowledge base."

    def add_arguments(self, parser) -> None:
        parser.add_argument(
            "--reset",
            action="store_true",
            help="Clear all WARETRACE tables before re-seeding deterministic demo fixtures.",
        )

    def handle(self, *args, **options) -> None:
        if options.get("reset"):
            reset_demo_database()
            self.stdout.write(self.style.SUCCESS("Reset and seeded WARETRACE baseline fixtures."))
        else:
            seed_if_empty()
            self.stdout.write(self.style.SUCCESS("Seeded WARETRACE baseline fixtures (if empty)."))
