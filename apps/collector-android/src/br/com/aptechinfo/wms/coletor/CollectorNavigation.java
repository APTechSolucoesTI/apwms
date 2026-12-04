package br.com.aptechinfo.wms.coletor;

import java.net.URI;
import java.net.URISyntaxException;

final class CollectorNavigation {
    private static final String HOST = "apwms.aptechinfo.app.br";

    private CollectorNavigation() {}

    static String entryUrl() {
        return "https://" + HOST + "/coletor";
    }

    static String resolve(String url) {
        if (url == null) return null;
        try {
            URI uri = new URI(url);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || !HOST.equalsIgnoreCase(uri.getHost())
                    || uri.getRawUserInfo() != null || (uri.getPort() != -1 && uri.getPort() != 443)) {
                return null;
            }
            String path = uri.getRawPath();
            return "/coletor".equals(path) || "/login".equals(path) ? url : entryUrl();
        } catch (URISyntaxException e) {
            return null;
        }
    }
}
