package br.com.aptechinfo.wms.coletor;

public final class CollectorNavigationTest {
    public static void main(String[] args) {
        var origin = "https://apwms.aptechinfo.app.br";
        expect(CollectorNavigation.entryUrl(), origin + "/coletor");
        expect(CollectorNavigation.resolve(origin + "/coletor?remessa=123"),
            origin + "/coletor?remessa=123");
        expect(CollectorNavigation.resolve(origin + "/login"), origin + "/login");
        expect(CollectorNavigation.resolve(origin + "/dashboard"), origin + "/coletor");
        expect(CollectorNavigation.resolve(origin + "/settings/integração"), origin + "/coletor");
        expect(CollectorNavigation.resolve(origin + "/coletor/../dashboard"), origin + "/coletor");
        expect(CollectorNavigation.resolve(origin + "/coletor%2f.."), origin + "/coletor");
        for (String rejected : new String[] {
            null, "http://apwms.aptechinfo.app.br/coletor", origin + ":8443/coletor",
            "https://apwms.aptechinfo.app.br.exemplo.com/coletor",
            "https://apwms.aptechinfo.app.br@exemplo.com/coletor",
            "https://visitante@apwms.aptechinfo.app.br/coletor",
            "https://apwms.aptechinfo.app.br\\@exemplo.com/coletor", "intent://scan",
            "file:///data/local/tmp/index.html", "javascript:alert(1)", "data:text/plain,teste"
        }) expect(CollectorNavigation.resolve(rejected), null);
        System.out.println("Política de navegação do coletor validada");
    }

    private static void expect(String actual, String expected) {
        if (!java.util.Objects.equals(actual, expected)) {
            throw new AssertionError("Esperado " + expected + ", recebido " + actual);
        }
    }
}
